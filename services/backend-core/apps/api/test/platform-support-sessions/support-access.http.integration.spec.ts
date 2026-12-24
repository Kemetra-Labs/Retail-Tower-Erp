/**
 * RTV-58 — support access requests end to end (`support-access.openapi.yaml`):
 * who may call each operation, every transition and its refusal, expiry, the
 * audit rows, paging, the 503 without the table's permission, and a tenant's
 * suspension, reactivation and deletion ending its open grants.
 *
 * Real PostgreSQL (all migrations) and the production modules; the domain pool
 * is the NOBYPASSRLS `app_test` role. Only Redis, email and the async audit
 * enqueuer are substituted. No guard is overridden.
 */
import "reflect-metadata";

import { randomUUID } from "node:crypto";

import { generateRawToken, hashPassword, hashToken } from "@data-pulse-2/auth";
import { Logger, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import cookieParser from "cookie-parser";
import request from "supertest";

import { AUDIT_JOB_ENQUEUER, NoOpAuditJobEnqueuer } from "../../src/audit/audit-job.enqueuer";
import { AuditModule } from "../../src/audit/audit.module";
import { AuthModule } from "../../src/auth/auth.module";
import { GlobalExceptionFilter } from "../../src/common/exception.filter";
import type { RedisLike } from "../../src/common/rate-limit/rate-limit";
import { RequestIdInterceptor } from "../../src/common/request-id.interceptor";
import { ZodValidationPipe } from "../../src/common/zod-validation.pipe";
import { ContextModule } from "../../src/context/context.module";
import { AUTH_LOOKUP_POOL, PG_POOL } from "../../src/database";
import { EMAIL_JOB_ENQUEUER, NoOpEmailJobEnqueuer } from "../../src/email/email-job.enqueuer";
import * as metrics from "../../src/observability/metrics/support-access.metrics";
import { loadOpenApiContracts } from "../../src/openapi/loader";
import { PlatformSupportSessionsModule } from "../../src/platform-support-sessions/platform-support-sessions.module";
import { hasActiveGrant } from "../../src/platform-support-sessions/support-access.store";
import { withSupportSessionCtx } from "../../src/platform-support-sessions/support-session.lifecycle";
import { REDIS_CLIENT } from "../../src/redis";
import { TenantsModule } from "../../src/tenants/tenants.module";
import {
  APP_ROLE_NAME,
  applyAllUpAndCreateAppRole,
  startPgEnv,
  stopPgEnv,
  type PgTestEnv,
} from "../_helpers/postgres-container";
import { SAME_ORIGIN } from "../_helpers/same-origin";

class AlwaysAllowRedis implements RedisLike {
  async incrWindow(): Promise<{ count: number; ttlMs: number }> { return { count: 1, ttlMs: -1 }; }
  async pttl(): Promise<number> { return -1; }
  async decr(): Promise<number> { return 0; }
  async del(): Promise<number> { return 0; }
}

const STAFF_URL = "/api/v1/platform/support-access";
const SHOP_URL = "/api/v1/support-access";
const PASSWORD = "Rtv58-Password-ok!";
const REASON = "Till 2 shows old prices";
const uuid = (tail: string): string => `00580000-0000-4000-8000-${tail.padStart(12, "0")}`;

const SHOP = uuid("a1");
const OTHER_SHOP = uuid("a2");
const PAUSED = uuid("a3");
const GONE = uuid("a4");

type Person =
  | "staff" | "staff2" | "namelessStaff" | "emailNameStaff" | "staffOwner"
  | "owner" | "tenantAdmin" | "manager" | "otherOwner" | "exStaffOwner";
const PEOPLE: Record<Person, { id: string; name: string | null; admin: boolean; tenant?: string; role?: string }> = {
  staff: { id: uuid("b1"), name: "Sam Support", admin: true },
  staff2: { id: uuid("b2"), name: "Second Staff", admin: true },
  namelessStaff: { id: uuid("b3"), name: "  ", admin: true },
  emailNameStaff: { id: uuid("b4"), name: "x@example.com", admin: true },
  staffOwner: { id: uuid("b5"), name: "Both Hats", admin: true, tenant: SHOP, role: "owner" },
  owner: { id: uuid("c1"), name: "Olive Owner", admin: false, tenant: SHOP, role: "owner" },
  tenantAdmin: { id: uuid("c2"), name: "Tina Admin", admin: false, tenant: SHOP, role: "tenant_admin" },
  manager: { id: uuid("c3"), name: "Max Manager", admin: false, tenant: SHOP, role: "store_manager" },
  otherOwner: { id: uuid("c4"), name: "Other Owner", admin: false, tenant: OTHER_SHOP, role: "owner" },
  exStaffOwner: { id: uuid("c5"), name: "Ex Staff", admin: false, tenant: SHOP, role: "owner" },
};
const OWNER_TOKEN = generateRawToken();

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let skipped = false;
const cookies = {} as Record<Person, string>;
let validStaffGrant: ValidateFunction;
let validShopGrant: ValidateFunction;
let validAudit: ValidateFunction;

const db = (): PgTestEnv => env!;
const http = (): ReturnType<typeof request> => request(app!.getHttpServer());
const get = (who: Person, path: string): request.Test => http().get(path).set("Cookie", cookies[who]).set(SAME_ORIGIN);
const post = (who: Person, path: string, body?: object, requestId: string = randomUUID()): request.Test => {
  const call = http().post(path).set("Cookie", cookies[who]).set(SAME_ORIGIN).set("x-request-id", requestId);
  return body === undefined ? call : call.send(body);
};
const code = (res: request.Response): string | undefined => (res.body as { error?: { code?: string } }).error?.code;

interface Grant {
  id: string;
  status: string;
  starts_at: string | null;
  expires_at: string | null;
  end_reason: string | null;
  requested_at: string;
  request_expires_at: string;
}
const ask = (who: Person = "staff", tenant: string = SHOP, extra: object = {}): request.Test =>
  post(who, STAFF_URL, { tenant_id: tenant, kind: "view", reason: REASON, ...extra });
async function requested(who: Person = "staff", tenant: string = SHOP): Promise<string> {
  return ((await ask(who, tenant).expect(201)).body as Grant).id;
}
async function approved(): Promise<string> {
  const id = await requested();
  await post("owner", `${SHOP_URL}/${id}/approve`, { duration_hours: 4 }).expect(200);
  return id;
}
const askRepair = (group = "tills", who: Person = "staff", tenant: string = SHOP): request.Test =>
  ask(who, tenant, { kind: "repair", repair_group: group });
async function repairRequested(group = "tills"): Promise<string> {
  return ((await askRepair(group).expect(201)).body as Grant).id;
}
async function repairApproved(group = "tills", hours = 1): Promise<string> {
  const id = await repairRequested(group);
  await post("owner", `${SHOP_URL}/${id}/approve`, { duration_hours: hours }).expect(200);
  return id;
}
async function auditOf(id: string): Promise<Array<Record<string, unknown>>> {
  const { rows } = await db().admin.query<Record<string, unknown>>(
    `SELECT action, tenant_id, actor_user_id, actor_label, request_id, metadata FROM audit_events
      WHERE metadata->>'grant_id' = $1 ORDER BY occurred_at, id`,
    [id],
  );
  return rows;
}
/** Run SQL past the guard trigger (moving the clock, clearing rows). */
async function pastTheGuard(sql: string, params: unknown[] = []): Promise<void> {
  const client = await db().admin.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(sql, params);
    await client.query("COMMIT");
  } finally {
    client.release();
  }
}
/** Move one grant `hours` into the past. */
const age = (id: string, hours: number): Promise<void> =>
  pastTheGuard(
    `UPDATE support_access_grants SET
       requested_at = requested_at - make_interval(hours => $2::int),
       request_expires_at = request_expires_at - make_interval(hours => $2::int),
       decided_at = decided_at - make_interval(hours => $2::int),
       starts_at = starts_at - make_interval(hours => $2::int),
       expires_at = expires_at - make_interval(hours => $2::int)
     WHERE id = $1`,
    [id, hours],
  );

async function seed(): Promise<void> {
  const a = db().admin;
  const hash = await hashPassword(PASSWORD);
  await a.query(
    `INSERT INTO tenants (id, slug, name, status, deleted_at) VALUES
       ($1, 'rtv58-shop', 'Shop', 'active', NULL), ($2, 'rtv58-other', 'Other', 'active', NULL),
       ($3, 'rtv58-paused', 'Paused', 'suspended', NULL), ($4, 'rtv58-gone', 'Gone', 'active', now())`,
    [SHOP, OTHER_SHOP, PAUSED, GONE],
  );
  await a.query(
    `INSERT INTO roles (id, tenant_id, code, name)
     SELECT gen_random_uuid(), t.id, r.code, r.code
       FROM (VALUES ($1::uuid), ($2::uuid)) t(id), (VALUES ('owner'), ('tenant_admin'), ('store_manager')) r(code)`,
    [SHOP, OTHER_SHOP],
  );
  for (const [key, p] of Object.entries(PEOPLE)) {
    await a.query(
      `INSERT INTO users (id, email, password_hash, display_name, is_platform_admin) VALUES ($1, $2, $3, $4, $5)`,
      [p.id, `${key.toLowerCase()}.rtv58@example.com`, hash, p.name, p.admin],
    );
    if (p.tenant === undefined) continue;
    await a.query(
      `INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind)
       SELECT gen_random_uuid(), $1, $2, id, 'all' FROM roles WHERE tenant_id = $1 AND code = $3`,
      [p.tenant, p.id, p.role],
    );
  }
  await a.query(
    `INSERT INTO auth_tokens (id, token_hash, tenant_id, user_id, scope, expires_at)
     VALUES (gen_random_uuid(), $1, $2, $3, 'dashboard_api', now() + interval '1 day')`,
    [hashToken(OWNER_TOKEN), SHOP, PEOPLE.owner.id],
  );
}

async function signIn(who: Person): Promise<void> {
  const res = await http()
    .post("/api/v1/auth/signin")
    .send({ email: `${who.toLowerCase()}.rtv58@example.com`, password: PASSWORD })
    .expect(200);
  const list = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
  cookies[who] = list.find((c) => c.startsWith("dp2_session="))!.split(";")[0]!;
  await db().admin.query(`UPDATE sessions SET active_tenant_id = $1 WHERE user_id = $2 AND revoked_at IS NULL`, [
    PEOPLE[who].tenant ?? null,
    PEOPLE[who].id,
  ]);
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err: unknown) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] !== "1") throw err;
    skipped = true;
    return;
  }
  await applyAllUpAndCreateAppRole(env);
  await seed();
  const moduleRef = await Test.createTestingModule({
    imports: [AuthModule, ContextModule, TenantsModule, AuditModule, PlatformSupportSessionsModule],
  })
    .overrideProvider(PG_POOL).useValue(env.app)
    .overrideProvider(AUTH_LOOKUP_POOL).useValue(env.admin)
    .overrideProvider(REDIS_CLIENT).useValue(new AlwaysAllowRedis())
    .overrideProvider(EMAIL_JOB_ENQUEUER).useValue(new NoOpEmailJobEnqueuer())
    .overrideProvider(AUDIT_JOB_ENQUEUER).useValue(new NoOpAuditJobEnqueuer())
    .compile();
  app = moduleRef.createNestApplication({ logger: false });
  app.use(cookieParser());
  app.useGlobalInterceptors(new RequestIdInterceptor());
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalPipes(new ZodValidationPipe());
  await app.init();
  for (const who of Object.keys(PEOPLE) as Person[]) await signIn(who);

  const contract = loadOpenApiContracts().find((c) => c.id === "support-access.openapi")!;
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema(contract.document as object, "sa");
  const schema = (name: string): ValidateFunction => ajv.compile({ $ref: `sa#/components/schemas/${name}` });
  validStaffGrant = schema("StaffSupportAccessGrant");
  validShopGrant = schema("ShopSupportAccessGrant");
  validAudit = schema("SupportAccessAuditMetadata");
}, 240_000);

afterAll(async () => {
  await app?.close().catch(() => undefined);
  if (env) await stopPgEnv(env);
}, 60_000);

beforeEach(async () => {
  if (skipped) return;
  await pastTheGuard("DELETE FROM support_access_grants");
  await db().admin.query(`UPDATE tenants SET status = 'active', deleted_at = NULL WHERE id = ANY($1)`, [[SHOP, OTHER_SHOP]]);
});

/** `it`, skipped only where Docker is missing and that is allowed. */
const test = (name: string, run: () => Promise<void>): void => {
  it(name, async () => {
    if (!skipped) await run();
  });
};

describe("support access: the normal path", () => {
  test("request, approve and end: bodies, times and audit rows", async () => {
    const rid = randomUUID();
    const asked = await post("staff", STAFF_URL, {
      tenant_id: SHOP, kind: "view", reason: `  ${REASON}  `, ticket_ref: "RTV-58",
    }, rid).expect(201);
    const grant = asked.body as Grant;
    expect(validStaffGrant(grant)).toBe(true);
    expect(grant).toMatchObject({ tenant_id: SHOP, status: "requested", reason: REASON, ticket_ref: "RTV-58" });
    expect(Date.parse(grant.request_expires_at) - Date.parse(grant.requested_at)).toBe(24 * 3_600_000);

    const ok = await post("owner", `${SHOP_URL}/${grant.id}/approve`, { duration_hours: 4 }).expect(200);
    const active = ok.body as Grant;
    expect(validShopGrant(active)).toBe(true);
    expect(active).toMatchObject({ status: "active", staff_name: "Sam Support", decided_by_name: "Olive Owner" });
    expect(Date.parse(active.expires_at!) - Date.parse(active.starts_at!)).toBe(4 * 3_600_000);

    const ended = await post("staff", `${STAFF_URL}/${grant.id}/end`).expect(200);
    expect(validStaffGrant(ended.body)).toBe(true);
    expect(ended.body).toMatchObject({ status: "ended", end_reason: "ended_by_staff" });

    const rows = await auditOf(grant.id);
    for (const row of rows) expect(validAudit(row["metadata"])).toBe(true);
    expect(rows).toEqual([
      expect.objectContaining({
        action: "platform.support_access.requested", tenant_id: SHOP, actor_user_id: PEOPLE.staff.id,
        actor_label: "platform_support", request_id: rid,
      }),
      expect.objectContaining({
        action: "platform.support_access.approved", actor_user_id: PEOPLE.owner.id, actor_label: null,
        metadata: { actor_kind: "shop_owner", outcome: "succeeded", grant_id: grant.id, kind: "view", duration_hours: 4 },
      }),
      expect.objectContaining({
        action: "platform.support_access.ended", actor_user_id: PEOPLE.staff.id, actor_label: "platform_support",
        metadata: {
          actor_kind: "platform_admin", outcome: "succeeded", grant_id: grant.id, kind: "view", end_reason: "ended_by_staff",
        },
      }),
    ]);
    expect(JSON.stringify(rows)).not.toContain(REASON);
  });

  test("the owner declines a request or stops the access; staff withdraw", async () => {
    const declined = await requested();
    const no = await post("owner", `${SHOP_URL}/${declined}/decline`).expect(200);
    expect(validShopGrant(no.body)).toBe(true);
    expect(no.body).toMatchObject({ status: "ended", end_reason: "declined", starts_at: null });

    const stopped = await post("owner", `${SHOP_URL}/${await approved()}/stop`).expect(200);
    expect(validShopGrant(stopped.body)).toBe(true);
    expect(stopped.body).toMatchObject({ status: "ended", end_reason: "stopped_by_owner" });

    const withdrawn = await post("staff", `${STAFF_URL}/${await requested()}/withdraw`).expect(200);
    expect(validStaffGrant(withdrawn.body)).toBe(true);
    expect(withdrawn.body).toMatchObject({ status: "ended", end_reason: "withdrawn" });
  });

  test("any owner of the shop can answer", async () => {
    const id = await requested();
    await post("exStaffOwner", `${SHOP_URL}/${id}/decline`).expect(200);
  });
});

describe("support access: who may call", () => {
  test("staff operations refuse everyone who is not staff", async () => {
    const id = await requested();
    expect(code(await ask("owner").expect(403))).toBe("forbidden");
    expect(code(await get("owner", STAFF_URL).expect(403))).toBe("forbidden");
    await post("owner", `${STAFF_URL}/${id}/withdraw`).expect(403);
    await post("owner", `${STAFF_URL}/${id}/end`).expect(403);
  });

  test("a staff account decides nothing for a shop, even as its owner", async () => {
    const id = await requested();
    const own = await requested("staffOwner");
    for (const grant of [id, own]) {
      expect(code(await post("staffOwner", `${SHOP_URL}/${grant}/approve`, { duration_hours: 1 }).expect(403))).toBe("forbidden");
      expect(code(await post("staffOwner", `${SHOP_URL}/${grant}/decline`).expect(403))).toBe("forbidden");
      expect(code(await post("staffOwner", `${SHOP_URL}/${grant}/stop`).expect(403))).toBe("forbidden");
    }
    expect(code(await get("staffOwner", SHOP_URL).expect(403))).toBe("forbidden");
    expect(await auditOf(id)).toHaveLength(1);
  });

  test("someone who asked as staff cannot approve it later as the owner", async () => {
    await db().admin.query(`UPDATE users SET is_platform_admin = true WHERE id = $1`, [PEOPLE.exStaffOwner.id]);
    const id = await requested("exStaffOwner");
    await db().admin.query(`UPDATE users SET is_platform_admin = false WHERE id = $1`, [PEOPLE.exStaffOwner.id]);
    expect(code(await post("exStaffOwner", `${SHOP_URL}/${id}/approve`, { duration_hours: 1 }).expect(403))).toBe("forbidden");
    expect(code(await post("exStaffOwner", `${SHOP_URL}/${id}/decline`).expect(403))).toBe("forbidden");
  });

  test("a tenant admin reads but does not decide; a store manager does neither", async () => {
    const id = await requested();
    const page = (await get("tenantAdmin", SHOP_URL).expect(200)).body as { items: Grant[] };
    expect(page.items.map((g) => g.id)).toEqual([id]);
    expect(code(await post("tenantAdmin", `${SHOP_URL}/${id}/approve`, { duration_hours: 1 }).expect(403))).toBe("forbidden");
    await get("manager", SHOP_URL).expect(403);
    await post("manager", `${SHOP_URL}/${id}/approve`, { duration_hours: 1 }).expect(403);
    for (const who of ["tenantAdmin", "manager"] as const) await post(who, `${SHOP_URL}/${id}/decline`).expect(403);
    await post("owner", `${SHOP_URL}/${id}/approve`, { duration_hours: 1 }).expect(200);
    for (const who of ["tenantAdmin", "manager"] as const) await post(who, `${SHOP_URL}/${id}/stop`).expect(403);
  });

  test("another shop's owner and another staff member get a 404 and see nothing", async () => {
    const id = await requested();
    await post("otherOwner", `${SHOP_URL}/${id}/approve`, { duration_hours: 1 }).expect(404);
    await post("otherOwner", `${SHOP_URL}/${id}/decline`).expect(404);
    await post("otherOwner", `${SHOP_URL}/${id}/stop`).expect(404);
    await post("staff2", `${STAFF_URL}/${id}/withdraw`).expect(404);
    await post("staff2", `${STAFF_URL}/${id}/end`).expect(404);
    expect((await get("otherOwner", SHOP_URL).expect(200)).body).toEqual({ items: [], next_cursor: null });
    expect((await get("staff2", STAFF_URL).expect(200)).body).toEqual({ items: [], next_cursor: null });
  });

  test("a bearer token, a missing session and a foreign Origin are refused", async () => {
    const id = await requested();
    await http().get(SHOP_URL).set("Authorization", `Bearer ${OWNER_TOKEN}`).expect(401);
    await http().get(STAFF_URL).expect(401);
    const res = await http()
      .post(`${SHOP_URL}/${id}/approve`)
      .set("Cookie", cookies.owner)
      .set({ Host: "api.test", Origin: "https://evil.example" })
      .send({ duration_hours: 1 })
      .expect(403);
    expect(code(res)).toBe("origin_rejected");
  });
});

describe("support access: refusals", () => {
  test("bad input is a 400", async () => {
    for (const extra of [
      { reason: "too short" }, { reason: "x".repeat(501) }, { reason: "long enough\u0000 text" }, { reason: "         a         " }, { kind: "repair" }, { kind: "emergency" },
      { kind: "repair", repair_group: "prices" }, { repair_group: "tills" }, { repair_group: null },
      { ticket_ref: "" }, { tenant_id: "nope" }, { duration_hours: 4 },
    ]) expect(code(await ask("staff", SHOP, extra).expect(400))).toBe("validation_error");
    await ask("staff", SHOP, { reason: "😀".repeat(500) }).expect(201);
    const id = await requested("staff2");
    for (const body of [{}, { duration_hours: 2 }, { duration_hours: "4" }]) {
      await post("owner", `${SHOP_URL}/${id}/approve`, body).expect(400);
    }
    await post("owner", `${SHOP_URL}/not-a-uuid/stop`).expect(400);
    for (const query of ["cursor=abc", "limit=0", "limit=101", "limit=1.5", "status=open", "tenant_id=x", "x=1"]) {
      expect(code(await get("staff", `${STAFF_URL}?${query}`).expect(400))).toBe("validation_error");
    }
    await get("owner", `${SHOP_URL}?tenant_id=${SHOP}`).expect(400);
  });

  test("a tenant that is missing, deleted or not active, and staff without a name to show", async () => {
    await ask("staff", uuid("ff")).expect(404);
    await ask("staff", GONE).expect(404);
    expect(code(await ask("staff", PAUSED).expect(409))).toBe("tenant_not_active");
    expect(code(await ask("namelessStaff").expect(409))).toBe("staff_name_required");
    expect(code(await ask("emailNameStaff").expect(409))).toBe("staff_name_required");
  });

  test("one open grant per staff member and shop, also when two requests cross", async () => {
    const results = await Promise.all([ask(), ask(), ask()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(results.filter((r) => r.status === 409).map(code)).toEqual(Array(2).fill("support_access_already_open"));
    await ask("staff2").expect(201);
    await ask("staff", OTHER_SHOP).expect(201);
  });

  test("an answered request cannot be answered again, and only active access can be stopped", async () => {
    const id = await requested();
    expect(code(await post("owner", `${SHOP_URL}/${id}/stop`).expect(409))).toBe("support_access_not_active");
    expect(code(await post("staff", `${STAFF_URL}/${id}/end`).expect(409))).toBe("support_access_not_active");
    const crossing = await Promise.all([
      post("owner", `${SHOP_URL}/${id}/approve`, { duration_hours: 1 }),
      post("exStaffOwner", `${SHOP_URL}/${id}/decline`),
      post("staff", `${STAFF_URL}/${id}/withdraw`),
    ]);
    expect(crossing.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    for (const lost of crossing.filter((r) => r.status === 409)) expect(code(lost)).toBe("support_access_not_pending");
    expect(await auditOf(id)).toHaveLength(2);
  });

  test("a request lapses after 24 hours and access expires on time; a new request is then possible", async () => {
    const lapsed = await requested();
    await age(lapsed, 25);
    expect(code(await post("owner", `${SHOP_URL}/${lapsed}/approve`, { duration_hours: 1 }).expect(409))).toBe("support_access_not_pending");
    expect(code(await post("staff", `${STAFF_URL}/${lapsed}/withdraw`).expect(409))).toBe("support_access_not_pending");
    const expired = await approved();
    await age(expired, 5);
    expect(code(await post("owner", `${SHOP_URL}/${expired}/stop`).expect(409))).toBe("support_access_not_active");
    await requested();
    const page = (await get("owner", SHOP_URL).expect(200)).body as { items: Grant[] };
    expect(page.items.map((g) => g.status)).toEqual(["requested", "expired", "lapsed"]);
    for (const grant of page.items) expect(validShopGrant(grant)).toBe(true);
  });

  test("without the table's permission every operation is a 503, and suspension still works", async () => {
    const id = await requested();
    await db().admin.query(`REVOKE UPDATE ON support_access_grants FROM ${APP_ROLE_NAME}`);
    try {
      for (const res of [
        await ask("staff2"),
        await get("staff", STAFF_URL),
        await post("staff", `${STAFF_URL}/${id}/withdraw`),
        await post("staff", `${STAFF_URL}/${id}/end`),
        await get("owner", SHOP_URL),
        await post("owner", `${SHOP_URL}/${id}/approve`, { duration_hours: 1 }),
        await post("owner", `${SHOP_URL}/${id}/decline`),
        await post("owner", `${SHOP_URL}/${id}/stop`),
      ]) {
        expect(res.status).toBe(503);
        expect(code(res)).toBe("support_access_unavailable");
      }
      const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      await setStatus("suspended").expect(200);
      await setStatus("active").expect(200);
      expect(warn.mock.calls.map(([m]) => String(m)).filter((m) => m.includes("(not_permitted)"))).toHaveLength(2);
      warn.mockRestore();
    } finally {
      await db().admin.query(`GRANT UPDATE ON support_access_grants TO ${APP_ROLE_NAME}`);
    }
  });
});

describe("support access: repairs", () => {
  test("a second yes for one group, under the view it depends on", async () => {
    const view = await approved();
    const asked = await askRepair("sync").expect(201);
    const grant = asked.body as Grant;
    expect(validStaffGrant(grant)).toBe(true);
    expect(grant).toMatchObject({ kind: "repair", repair_group: "sync", parent_grant_id: view, status: "requested" });

    // The view has 4 hours: the request lapses, and 24 hours are cut short, with it.
    const parent = ((await get("staff", STAFF_URL).expect(200)).body as { items: Grant[] }).items.find((g) => g.id === view)!;
    expect(grant.request_expires_at).toBe(parent.expires_at);
    const ok = await post("owner", `${SHOP_URL}/${grant.id}/approve`, { duration_hours: 24 }).expect(200);
    expect(validShopGrant(ok.body)).toBe(true);
    expect(ok.body).toMatchObject({ status: "active", kind: "repair", repair_group: "sync", expires_at: parent.expires_at });

    const rows = await auditOf(grant.id);
    for (const row of rows) expect(validAudit(row["metadata"])).toBe(true);
    expect(rows.map((r) => r["metadata"])).toEqual([
      { actor_kind: "platform_admin", outcome: "succeeded", grant_id: grant.id, kind: "repair", repair_group: "sync" },
      {
        actor_kind: "shop_owner", outcome: "succeeded", grant_id: grant.id, kind: "repair", repair_group: "sync",
        duration_hours: 24,
      },
    ]);
  });

  test("needs the caller's own active view of that shop", async () => {
    expect(code(await askRepair().expect(409))).toBe("support_view_required");
    const view = await requested();
    expect(code(await askRepair().expect(409))).toBe("support_view_required");
    await post("owner", `${SHOP_URL}/${view}/approve`, { duration_hours: 1 }).expect(200);
    expect(code(await askRepair("tills", "staff2").expect(409))).toBe("support_view_required");
    expect(code(await askRepair("tills", "staff", OTHER_SHOP).expect(409))).toBe("support_view_required");
    await askRepair().expect(201);
    await age(view, 2);
    expect(code(await askRepair("sync").expect(409))).toBe("support_view_required");
  });

  test("one open repair per group; another group is separate", async () => {
    await approved();
    const results = await Promise.all([askRepair(), askRepair(), askRepair("sync")]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 201, 409]);
    expect(results.filter((r) => r.status === 409).map(code)).toEqual(["support_access_already_open"]);
  });

  test("the same rules decide it: owner only, no staff account, once", async () => {
    await approved();
    const id = await repairRequested();
    await post("tenantAdmin", `${SHOP_URL}/${id}/approve`, { duration_hours: 1 }).expect(403);
    await post("staffOwner", `${SHOP_URL}/${id}/approve`, { duration_hours: 1 }).expect(403);
    await post("otherOwner", `${SHOP_URL}/${id}/approve`, { duration_hours: 1 }).expect(404);
    await post("owner", `${SHOP_URL}/${id}/decline`).expect(200);
    expect(code(await post("owner", `${SHOP_URL}/${id}/approve`, { duration_hours: 1 }).expect(409))).toBe("support_access_not_pending");
  });

  for (const [who, reason, act, actor] of [
    ["the owner stops", "stopped_by_owner", (id: string) => post("owner", `${SHOP_URL}/${id}/stop`), "shop_owner"],
    ["staff end", "ended_by_staff", (id: string) => post("staff", `${STAFF_URL}/${id}/end`), "platform_admin"],
    ["a suspension ends", "tenant_suspended", () => setStatus("suspended"), "platform_admin"],
  ] as const) test(`when ${who} the view, its open repairs end with it, one audit row each`, async () => {
    const view = await approved();
    const declined = await repairRequested("connection");
    await post("owner", `${SHOP_URL}/${declined}/decline`).expect(200);
    const active = await repairApproved("tills");
    const waiting = await repairRequested("sync");
    await act(view).expect(200);
    const { rows } = await db().admin.query<{ id: string; end_reason: string }>(`SELECT id, end_reason FROM support_access_grants`);
    expect(Object.fromEntries(rows.map((r) => [r.id, r.end_reason]))).toEqual({
      [view]: reason, [active]: reason, [waiting]: reason, [declined]: "declined",
    });
    for (const id of [view, active, waiting]) {
      const ends = (await auditOf(id)).filter((r) => r["action"] === "platform.support_access.ended");
      expect(ends).toHaveLength(1);
      expect(validAudit(ends[0]!["metadata"])).toBe(true);
      expect(ends[0]).toMatchObject({ metadata: { end_reason: reason, actor_kind: actor } });
    }
    if (reason === "tenant_suspended") return;
    const page = (await get("owner", SHOP_URL).expect(200)).body as { items: Grant[] };
    for (const grant of page.items) expect(validShopGrant(grant)).toBe(true);
  });

  test("a repair stops or ends alone; an expired one does not block ending the view", async () => {
    const view = await approved();
    await post("owner", `${SHOP_URL}/${await repairApproved("tills")}/stop`).expect(200);
    await post("staff", `${STAFF_URL}/${await repairApproved("sync")}/end`).expect(200);
    await post("staff", `${STAFF_URL}/${await repairRequested("tills")}/withdraw`).expect(200);
    const expired = await repairApproved("connection");
    await age(expired, 2);
    const stopped = await post("owner", `${SHOP_URL}/${view}/stop`).expect(200);
    expect(stopped.body).toMatchObject({ id: view, status: "ended" });
    const { rows } = await db().admin.query(`SELECT end_reason FROM support_access_grants WHERE id = $1`, [expired]);
    expect(rows).toEqual([{ end_reason: null }]);
  });

  test("a stop of the view and an approval or request of a repair never leave one open", async () => {
    for (let round = 0; round < 8; round += 1) {
      const view = await approved();
      const waiting = await repairRequested("tills");
      const [stop, approve, askMore, decline] = await Promise.all([
        post("owner", `${SHOP_URL}/${view}/stop`),
        post("exStaffOwner", `${SHOP_URL}/${waiting}/approve`, { duration_hours: 1 }),
        askRepair("sync"),
        round % 2 === 0 ? post("staff", `${STAFF_URL}/${waiting}/withdraw`) : post("owner", `${SHOP_URL}/${waiting}/decline`),
      ]);
      expect(stop.status).toBe(200);
      expect([200, 409]).toContain(approve.status);
      expect([201, 409]).toContain(askMore.status);
      expect([200, 409]).toContain(decline.status);
      const { rows } = await db().admin.query(`SELECT id FROM support_access_grants WHERE ended_at IS NULL`);
      expect(rows).toEqual([]);
    }
  });

  test("an approval takes the view's lock before the repair's, the order a stop uses", async () => {
    const view = await approved();
    const repair = await repairRequested();
    const holder = await db().admin.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM support_access_grants WHERE id = $1 FOR UPDATE", [view]);
      const approving = post("owner", `${SHOP_URL}/${repair}/approve`, { duration_hours: 1 }).then((res) => res);
      let waiting = 0;
      for (let i = 0; i < 200 && waiting === 0; i += 1) {
        const { rows } = await db().admin.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%support_access_grants%'`,
        );
        waiting = rows[0]!.n;
        await new Promise((next) => setTimeout(next, 20));
      }
      expect(waiting).toBe(1);
      await holder.query("SELECT 1 FROM support_access_grants WHERE id = $1 FOR UPDATE NOWAIT", [repair]);
      await holder.query("COMMIT");
      expect((await approving).status).toBe(200);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
  });

  test("before migration 0171 the operations are a 503, and a suspension says what it left open", async () => {
    await db().admin.query("ALTER TABLE support_access_grants RENAME COLUMN repair_group TO repair_group_away");
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    try {
      expect(code(await ask().expect(503))).toBe("support_access_unavailable");
      await setStatus("suspended").expect(200);
      expect(warn.mock.calls.map(([m]) => String(m)).filter((m) => m.includes("(outdated)"))).toHaveLength(1);
    } finally {
      warn.mockRestore();
      await db().admin.query("ALTER TABLE support_access_grants RENAME COLUMN repair_group_away TO repair_group");
    }
  });
});

describe("support access: without the table", () => {
  test("the operations are a 503; suspending, reactivating and deleting still work", async () => {
    await db().admin.query("ALTER TABLE support_access_grants RENAME TO support_access_grants_away");
    try {
      await ask().expect(503);
      await get("staff", STAFF_URL).expect(503);
      await get("owner", SHOP_URL).expect(503);
      await post("owner", `${SHOP_URL}/${uuid("ee")}/stop`).expect(503);
      await setStatus("suspended").expect(200);
      await setStatus("active").expect(200);
      await http().delete(`/api/v1/tenants/${SHOP}`).set("Cookie", cookies.staff).set(SAME_ORIGIN).expect(204);
    } finally {
      await db().admin.query("ALTER TABLE support_access_grants_away RENAME TO support_access_grants");
    }
  });
});

function setStatus(status: string): request.Test {
  return http().patch(`/api/v1/tenants/${SHOP}`).set("Cookie", cookies.staff).set(SAME_ORIGIN).send({ status });
}

describe("support access: lists", () => {
  test("pages newest first without gaps, and filters by status and tenant", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const id = await requested();
      ids.unshift(id);
      await post("staff", `${STAFF_URL}/${id}/withdraw`).expect(200);
    }
    const other = await requested("staff", OTHER_SHOP);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string = `${SHOP_URL}?limit=2${cursor === null ? "" : `&cursor=${cursor}`}`;
      const page = (await get("owner", url).expect(200)).body as { items: Grant[]; next_cursor: string | null };
      seen.push(...page.items.map((g) => g.id));
      cursor = page.next_cursor;
    } while (cursor !== null);
    expect(seen).toEqual(ids);
    const list = async (query: string): Promise<string[]> =>
      ((await get("staff", `${STAFF_URL}?${query}`).expect(200)).body as { items: Grant[] }).items.map((g) => g.id);
    expect(await list("")).toEqual([other, ...ids]);
    expect(await list("status=requested")).toEqual([other]);
    expect(await list(`tenant_id=${SHOP}`)).toEqual(ids);
  });

  test("pages by microseconds, then by id", async () => {
    const ids = [await requested("staff"), await requested("staff2"), await requested("staffOwner")];
    const at = "2026-12-23T10:00:00.12345";
    for (const [i, micros] of ["6Z", "6Z", "7Z"].entries()) {
      await pastTheGuard(
        `UPDATE support_access_grants SET requested_at = $2::timestamptz,
                request_expires_at = $2::timestamptz + interval '24 hours' WHERE id = $1`,
        [ids[i], `${at}${micros}`],
      );
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string = `${SHOP_URL}?limit=1${cursor === null ? "" : `&cursor=${cursor}`}`;
      const page = (await get("owner", url).expect(200)).body as { items: Grant[]; next_cursor: string | null };
      seen.push(...page.items.map((g) => g.id));
      cursor = page.next_cursor;
    } while (cursor !== null && seen.length < 6);
    expect(seen).toEqual([ids[2], ...[ids[0]!, ids[1]!].sort().reverse()]);
  });

  test("a name that was removed or looks like an email is not shown", async () => {
    await requested();
    for (const name of [null, "sam@example.com"]) {
      await db().admin.query(`UPDATE users SET display_name = $1 WHERE id = $2`, [name, PEOPLE.staff.id]);
      const page = (await get("owner", SHOP_URL).expect(200)).body as { items: Array<{ staff_name: string | null }> };
      expect(page.items.map((g) => g.staff_name)).toEqual([null]);
    }
    await db().admin.query(`UPDATE users SET display_name = $1 WHERE id = $2`, [PEOPLE.staff.name, PEOPLE.staff.id]);
  });
});

describe("support access: the tenant's state", () => {
  test("suspending ends open grants only, with one audit row each", async () => {
    const expired = await approved();
    await age(expired, 5);
    const active = await approved();
    const waiting = await requested("staff2");
    const elsewhere = await requested("staff", OTHER_SHOP);
    await setStatus("suspended").expect(200);
    const { rows } = await db().admin.query<{ id: string; end_reason: string | null }>(
      `SELECT id, end_reason FROM support_access_grants`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.id, r.end_reason]))).toEqual({
      [expired]: null, [active]: "tenant_suspended", [waiting]: "tenant_suspended", [elsewhere]: null,
    });
    const last = (await auditOf(active)).at(-1)!;
    expect(validAudit(last["metadata"])).toBe(true);
    expect(last).toMatchObject({ actor_user_id: PEOPLE.staff.id, metadata: { end_reason: "tenant_suspended" } });
    await get("owner", SHOP_URL).expect(404);
  });

  test("a grant left open by a suspension ends before the tenant is active again", async () => {
    const id = await approved();
    await db().admin.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [SHOP]);
    await setStatus("active").expect(200);
    const page = (await get("owner", SHOP_URL).expect(200)).body as { items: Grant[] };
    expect(page.items).toEqual([expect.objectContaining({ id, status: "ended", end_reason: "tenant_suspended" })]);
  });

  test("a request or an approval waits for a suspension under way, then is refused", async () => {
    const id = await requested("staff2");
    const suspending = await db().admin.connect();
    try {
      await suspending.query("BEGIN");
      await suspending.query("UPDATE tenants SET status = 'suspended' WHERE id = $1", [SHOP]);
      const asking = ask().then((res) => res);
      const approving = post("owner", `${SHOP_URL}/${id}/approve`, { duration_hours: 1 }).then((res) => res);
      for (let i = 0; i < 200; i += 1) {
        const { rows } = await db().admin.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%for share%'`,
        );
        if (rows[0]!.n === 2) break;
        await new Promise((next) => setTimeout(next, 20));
      }
      await suspending.query("COMMIT");
      expect(code(await asking)).toBe("tenant_not_active");
      expect((await approving).status).toBe(404);
    } finally {
      suspending.release();
    }
  });

  test("a failure to close never blocks the suspension", async () => {
    const id = await approved();
    const holder = await db().admin.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM support_access_grants WHERE id = $1 FOR UPDATE", [id]);
      const res = await setStatus("suspended").expect(200);
      expect(res.body).toMatchObject({ status: "suspended" });
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    const { rows } = await db().admin.query(`SELECT 1 FROM support_access_grants WHERE id = $1 AND ended_at IS NULL`, [id]);
    expect(rows).toHaveLength(1);
  });

  test("deleting the tenant ends its grants; renaming it does not", async () => {
    const id = await approved();
    const patch = http().patch(`/api/v1/tenants/${SHOP}`).set("Cookie", cookies.staff).set(SAME_ORIGIN);
    await patch.send({ name: "Shop 2" }).expect(200);
    expect(await auditOf(id)).toHaveLength(2);
    await http().delete(`/api/v1/tenants/${SHOP}`).set("Cookie", cookies.staff).set(SAME_ORIGIN).expect(204);
    expect((await auditOf(id)).at(-1)).toMatchObject({ metadata: { end_reason: "tenant_suspended" } });
  });
});

describe("support access: report mode", () => {
  const saved = process.env["SUPPORT_ACCESS_MODE"];
  afterEach(() => {
    if (saved === undefined) delete process.env["SUPPORT_ACCESS_MODE"];
    else process.env["SUPPORT_ACCESS_MODE"] = saved;
    jest.restoreAllMocks();
  });

  test("counts a view with and without a grant, and admits both", async () => {
    process.env["SUPPORT_ACCESS_MODE"] = "report";
    const counted: string[] = [];
    let arrived: () => void = () => undefined;
    jest.spyOn(metrics, "recordSupportAccessRequest").mockImplementation((attrs) => {
      counted.push(attrs.grant);
      arrived();
    });
    const view = async (): Promise<void> => {
      const done = new Promise<void>((resolve) => { arrived = resolve; });
      await get("staff", `/api/v1/tenants/${SHOP}/members`).expect(200);
      await done;
    };
    await view();
    const id = await approved();
    await view();
    await age(id, 5);
    await view();
    expect(counted).toEqual(["none", "held", "none"]);
  });

  test("a repair counts as held only for its own group, and only while its view is active", async () => {
    const held = (access: "view" | "tills" | "sync"): Promise<boolean> =>
      withSupportSessionCtx(db().app, (client) => hasActiveGrant(client, SHOP, PEOPLE.staff.id, access));
    const view = await approved();
    expect(await held("tills")).toBe(false);
    const repair = await repairRequested("tills");
    expect(await held("tills")).toBe(false);
    await post("owner", `${SHOP_URL}/${repair}/approve`, { duration_hours: 1 }).expect(200);
    expect([await held("view"), await held("tills"), await held("sync")]).toEqual([true, true, false]);
    const heldBy = (tenantId: string, staffId: string): Promise<boolean> =>
      withSupportSessionCtx(db().app, (client) => hasActiveGrant(client, tenantId, staffId, "view"));
    expect([await heldBy(SHOP, PEOPLE.staff2.id), await heldBy(OTHER_SHOP, PEOPLE.staff.id)]).toEqual([false, false]);
    // Even if a suspension left them open.
    await db().admin.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [SHOP]);
    expect([await held("view"), await held("tills")]).toEqual([false, false]);
    await db().admin.query(`UPDATE tenants SET status = 'active' WHERE id = $1`, [SHOP]);
    // Even if a bug ended the view and left the repair open.
    await pastTheGuard(`UPDATE support_access_grants SET ended_at = now(), end_reason = 'stopped_by_owner' WHERE id = $1`, [view]);
    expect([await held("view"), await held("tills")]).toEqual([false, false]);
  });

  test("a locked grants table never takes the pool from other requests", async () => {
    process.env["SUPPORT_ACCESS_MODE"] = "report";
    const counted = jest.spyOn(metrics, "recordSupportAccessRequest").mockImplementation(() => undefined);
    const holder = await db().admin.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("LOCK TABLE support_access_grants IN ACCESS EXCLUSIVE MODE");
      for (let i = 0; i < 15; i += 1) await get("staff", `/api/v1/tenants/${SHOP}/members`).expect(200);
      await get("owner", `/api/v1/tenants/${SHOP}`).expect(200);
      for (let i = 0; i < 100 && counted.mock.calls.length < 15; i += 1) await new Promise((r) => setTimeout(r, 20));
      expect(counted.mock.calls.map(([attrs]) => attrs.grant)).toEqual(Array(15).fill("unknown"));
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
  });
});
