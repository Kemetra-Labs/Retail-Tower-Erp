/**
 * RTV-58 — inviting a shop's first owner end to end (`first-owner-invitation.openapi.yaml`): who
 * may, when it is refused, replacing and cancelling, the checks made again at accept, crossing
 * requests, the audit rows, and the 503 without the table's permission, under which ordinary
 * invitations still work.
 *
 * Real PostgreSQL (all migrations) and the production modules; the domain pool is the NOBYPASSRLS
 * `app_test` role. Only Redis, email and the async audit enqueuer are substituted.
 */
import "reflect-metadata";

import { randomUUID } from "node:crypto";

import { generateRawToken, hashPassword, hashToken } from "@data-pulse-2/auth";
import type { INestApplication } from "@nestjs/common";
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
import { MembershipsModule } from "../../src/memberships/memberships.module";
import { loadOpenApiContracts } from "../../src/openapi/loader";
import { REDIS_CLIENT } from "../../src/redis";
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
  async get(): Promise<string | null> { return null; }
}

const sent: Array<{ email: string; rawToken: string; tenantId: string }> = [];
class CapturingEmail extends NoOpEmailJobEnqueuer {
  override async enqueueInvitation(job: { email: string; rawToken: string; tenantId: string }): Promise<void> {
    sent.push(job);
  }
}

const PASSWORD = "Rtv58-Password-ok!";
const ids = { staff: randomUUID(), staff2: randomUUID(), olive: randomUUID(), other: randomUUID() };
type Person = keyof typeof ids;
const address = (who: Person): string => `${who}.first@example.com`;

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let skipped = false;
const cookies = {} as Record<Person, string>;
let validState: ValidateFunction;
let validAudit: ValidateFunction;

const admin = (): PgTestEnv["admin"] => env!.admin;
const http = (): ReturnType<typeof request> => request(app!.getHttpServer());
const url = (tenant: string): string => `/api/v1/platform/tenants/${tenant}/first-owner-invitation`;
const read = (tenant: string, who: Person = "staff"): request.Test => http().get(url(tenant)).set("Cookie", cookies[who]);
const invite = (tenant: string, email: string, who: Person = "staff"): request.Test =>
  http().post(url(tenant)).set("Cookie", cookies[who]).set(SAME_ORIGIN).set("x-request-id", randomUUID()).send({ email });
const cancel = (tenant: string, who: Person = "staff"): request.Test =>
  http().delete(url(tenant)).set("Cookie", cookies[who]).set(SAME_ORIGIN);
const accept = (token: string): request.Test => http().post("/api/v1/invitations/accept").set(SAME_ORIGIN).send({ token });
const code = (res: request.Response): string | undefined => (res.body as { error?: { code?: string } }).error?.code;
const lastToken = (): string => sent.at(-1)!.rawToken;

/** A new shop without members, as `POST /tenants` leaves it. */
async function shop(extra: { status?: string; roles?: boolean } = {}): Promise<string> {
  const id = randomUUID();
  await admin().query(`INSERT INTO tenants (id, slug, name, status) VALUES ($1, $2, 'Shop', $3)`, [id, `fo-${id}`, extra.status ?? "active"]);
  if (extra.roles !== false) {
    await admin().query(
      `INSERT INTO roles (id, tenant_id, code, name) SELECT gen_random_uuid(), $1, c, c FROM unnest(ARRAY['owner','store_manager']) c`,
      [id],
    );
  }
  return id;
}
async function join(tenant: string, who: Person, role = "owner", revoked = false): Promise<void> {
  await admin().query(
    `INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind, revoked_at)
     SELECT gen_random_uuid(), $1, $2, id, 'all', CASE WHEN $4 THEN now() END FROM roles WHERE tenant_id = $1 AND code = $3`,
    [tenant, ids[who], role, revoked],
  );
}
async function ordinaryInvitation(tenant: string, email: string): Promise<string> {
  const token = generateRawToken();
  await admin().query(
    `INSERT INTO invitations (id, tenant_id, email, role_id, store_access_kind, invited_by_user_id, token_hash, expires_at)
     SELECT gen_random_uuid(), $1, $2, id, 'all', $3, $4, now() + interval '7 days' FROM roles WHERE tenant_id = $1 AND code = 'owner'`,
    [tenant, email, ids.staff, hashToken(token)],
  );
  return token;
}
async function members(tenant: string): Promise<string[]> {
  const { rows } = await admin().query<{ user_id: string }>(`SELECT user_id FROM memberships WHERE tenant_id = $1`, [tenant]);
  return rows.map((row) => row.user_id);
}
async function auditOf(tenant: string): Promise<Array<{ action: string; actor_user_id: string; target_id: string; metadata: unknown }>> {
  const { rows } = await admin().query(
    `SELECT action, actor_user_id, target_id, metadata FROM audit_events
      WHERE tenant_id = $1 AND action LIKE 'platform.first_owner.%' ORDER BY occurred_at, id`,
    [tenant],
  );
  return rows;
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
  const hash = await hashPassword(PASSWORD);
  for (const who of Object.keys(ids) as Person[]) {
    await admin().query(`INSERT INTO users (id, email, password_hash, display_name, is_platform_admin) VALUES ($1, $2, $3, $4, $5)`, [
      ids[who], address(who), hash, who, who.startsWith("staff"),
    ]);
  }
  const moduleRef = await Test.createTestingModule({ imports: [AuthModule, ContextModule, AuditModule, MembershipsModule] })
    .overrideProvider(PG_POOL).useValue(env.app)
    .overrideProvider(AUTH_LOOKUP_POOL).useValue(env.admin)
    .overrideProvider(REDIS_CLIENT).useValue(new AlwaysAllowRedis())
    .overrideProvider(EMAIL_JOB_ENQUEUER).useValue(new CapturingEmail())
    .overrideProvider(AUDIT_JOB_ENQUEUER).useValue(new NoOpAuditJobEnqueuer())
    .compile();
  app = moduleRef.createNestApplication({ logger: false });
  app.use(cookieParser());
  app.useGlobalInterceptors(new RequestIdInterceptor());
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalPipes(new ZodValidationPipe());
  await app.init();
  for (const who of Object.keys(ids) as Person[]) {
    const res = await http().post("/api/v1/auth/signin").send({ email: address(who), password: PASSWORD }).expect(200);
    const list = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
    cookies[who] = list.find((c) => c.startsWith("dp2_session="))!.split(";")[0]!;
  }
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema(loadOpenApiContracts().find((c) => c.id === "first-owner-invitation.openapi")!.document as object, "fo");
  validState = ajv.compile({ $ref: "fo#/components/schemas/FirstOwnerState" });
  validAudit = ajv.compile({ $ref: "fo#/components/schemas/FirstOwnerAuditMetadata" });
}, 240_000);

afterAll(async () => {
  await app?.close().catch(() => undefined);
  if (env) await stopPgEnv(env);
}, 60_000);

beforeEach(() => {
  sent.length = 0;
});

/** `it`, skipped only where Docker is missing and that is allowed. */
const test = (name: string, run: () => Promise<void>): void => {
  it(name, async () => {
    if (!skipped) await run();
  });
};

describe("first owner: the normal path", () => {
  test("invite, accept: the shop has its owner and no second one can be invited", async () => {
    const tenant = await shop();
    const before = await read(tenant).expect(200);
    expect(validState(before.body)).toBe(true);
    expect(before.body).toEqual({ tenant_id: tenant, allowed: true, reason: null, invitation: null });

    const made = await invite(tenant, `  ${address("olive").toUpperCase()} `).expect(201);
    expect(validState(made.body)).toBe(true);
    expect(made.body).toMatchObject({ allowed: true, invitation: { email: address("olive"), status: "pending" } });
    expect(JSON.stringify(made.body)).not.toContain(lastToken());
    expect(sent).toEqual([{ email: address("olive"), rawToken: expect.any(String), tenantId: tenant }]);

    const joined = await accept(lastToken());
    expect(joined.status).toBeLessThan(300);
    expect(await members(tenant)).toEqual([ids.olive]);

    expect((await read(tenant).expect(200)).body).toMatchObject({
      allowed: false, reason: "shop_has_members", invitation: { status: "accepted" },
    });
    expect(code(await invite(tenant, address("other")).expect(409))).toBe("shop_has_members");
    expect(code(await cancel(tenant).expect(409))).toBe("invitation_accepted");
    const rows = await auditOf(tenant);
    expect(rows).toEqual([
      { action: "platform.first_owner.invited", actor_user_id: ids.staff, target_id: made.body.invitation.id, metadata: { replaced: false } },
    ]);
    expect(validAudit(rows[0]!.metadata)).toBe(true);
  });

  test("a wrong address is corrected by any staff member; the first link stops working", async () => {
    const tenant = await shop();
    await invite(tenant, address("other")).expect(201);
    const wrong = lastToken();
    await invite(tenant, address("olive"), "staff2").expect(201);
    expect((await accept(wrong)).status).toBe(400);
    expect((await accept(lastToken())).status).toBeLessThan(300);
    expect(await members(tenant)).toEqual([ids.olive]);
    expect((await auditOf(tenant)).map((row) => row.metadata)).toEqual([{ replaced: false }, { replaced: true }]);
  });

  test("sending to the same address again works, and an expired one is replaced", async () => {
    const tenant = await shop();
    await invite(tenant, address("olive")).expect(201);
    await invite(tenant, address("olive")).expect(201);
    await admin().query(`UPDATE invitations SET expires_at = now() - interval '1 minute' WHERE tenant_id = $1 AND status = 'pending'`, [tenant]);
    expect((await read(tenant)).body.invitation.status).toBe("expired");
    expect((await invite(tenant, address("olive")).expect(201)).body.invitation.status).toBe("pending");
    expect((await auditOf(tenant)).at(-1)!.metadata).toEqual({ replaced: false });
  });

  test("a cancelled link stops working; cancelling nothing changes nothing", async () => {
    const tenant = await shop();
    await invite(tenant, address("olive")).expect(201);
    expect((await cancel(tenant, "staff2").expect(200)).body).toMatchObject({ allowed: true, invitation: { status: "revoked" } });
    expect((await accept(lastToken())).status).toBe(400);
    await cancel(tenant).expect(200);
    expect((await auditOf(tenant)).map((row) => row.action)).toEqual([
      "platform.first_owner.invited", "platform.first_owner.cancelled",
    ]);
  });
});

describe("first owner: refusals", () => {
  test("only staff with a session, from a trusted origin", async () => {
    const tenant = await shop();
    await http().get(url(tenant)).expect(401);
    const bearer = generateRawToken();
    await admin().query(
      `INSERT INTO auth_tokens (id, token_hash, tenant_id, user_id, scope, expires_at)
       VALUES (gen_random_uuid(), $1, $2, $3, 'dashboard_api', now() + interval '1 day')`,
      [hashToken(bearer), tenant, ids.staff],
    );
    await http().get(url(tenant)).set("Authorization", `Bearer ${bearer}`).expect(401);
    await read(tenant, "olive").expect(403);
    await invite(tenant, address("olive"), "olive").expect(403);
    await cancel(tenant, "olive").expect(403);
    const foreign = await http().post(url(tenant)).set("Cookie", cookies.staff).set("Origin", "https://evil.example").send({ email: address("olive") });
    expect([foreign.status, code(foreign)]).toEqual([403, "origin_rejected"]);
    await invite(tenant, "not an address").expect(400);
    await read(randomUUID()).expect(404);
    await invite(randomUUID(), address("olive")).expect(404);
    expect(sent).toEqual([]);
  });

  test("a shop that has or had any member, staff and revoked ones included", async () => {
    const [staffed, former] = [await shop(), await shop()];
    await join(staffed, "staff2");
    await join(former, "other", "store_manager", true);
    for (const tenant of [staffed, former]) {
      expect(code(await invite(tenant, address("olive")).expect(409))).toBe("shop_has_members");
    }
  });

  test("a paused shop, a staff address, a waiting ordinary invitation, a missing role", async () => {
    expect(code(await invite(await shop({ status: "suspended" }), address("olive")).expect(409))).toBe("tenant_not_active");
    expect(code(await invite(await shop(), address("staff2")).expect(409))).toBe("staff_account_not_allowed");
    expect(code(await invite(await shop({ roles: false }), address("olive")).expect(409))).toBe("owner_role_missing");
    const tenant = await shop();
    await invite(tenant, address("other")).expect(201);
    await ordinaryInvitation(tenant, address("olive"));
    expect(code(await invite(tenant, address("olive")).expect(409))).toBe("invitation_already_pending");
    // The refused call changed nothing: the earlier invitation still stands.
    expect((await read(tenant)).body.invitation).toMatchObject({ email: address("other"), status: "pending" });
  });
});

describe("first owner: checked again at accept", () => {
  test("an old link is refused once the shop got a member another way", async () => {
    const tenant = await shop();
    await invite(tenant, address("other")).expect(201);
    const ordinary = await ordinaryInvitation(tenant, address("olive"));
    expect((await accept(ordinary)).status).toBeLessThan(300);
    expect((await accept(lastToken())).status).toBe(400);
    expect(await members(tenant)).toEqual([ids.olive]);
  });

  test("refused for a paused shop and for an invitee who became staff", async () => {
    const [paused, promoted] = [await shop(), await shop()];
    await invite(paused, address("olive")).expect(201);
    await admin().query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [paused]);
    expect((await accept(lastToken())).status).toBe(400);

    await invite(promoted, address("other")).expect(201);
    await admin().query(`UPDATE users SET is_platform_admin = true WHERE id = $1`, [ids.other]);
    try {
      expect((await accept(lastToken())).status).toBe(400);
    } finally {
      await admin().query(`UPDATE users SET is_platform_admin = false WHERE id = $1`, [ids.other]);
    }
    expect([...(await members(paused)), ...(await members(promoted))]).toEqual([]);
  });

  test("a link and an ordinary invitation accepted at once never both win against the rule", async () => {
    for (let round = 0; round < 5; round += 1) {
      const tenant = await shop();
      await invite(tenant, address("other")).expect(201);
      const first = lastToken();
      const ordinary = await ordinaryInvitation(tenant, address("olive"));
      const [a, b] = await Promise.all([accept(first), accept(ordinary)]);
      // The ordinary one always works; the first-owner link only when it came first.
      expect(b.status).toBeLessThan(300);
      const joined = await members(tenant);
      expect(joined).toContain(ids.olive);
      expect(joined.includes(ids.other)).toBe(a.status < 300);
      expect(a.status < 300 || a.status === 400).toBe(true);
    }
  });

  test("accept against cancel, and against a replacement: exactly one wins", async () => {
    for (let round = 0; round < 5; round += 1) {
      const tenant = await shop();
      await invite(tenant, address("other")).expect(201);
      const first = lastToken();
      const against = round % 2 === 0 ? cancel(tenant) : invite(tenant, address("olive"));
      const [a, b] = await Promise.all([accept(first), against]);
      const accepted = a.status < 300;
      if (accepted) expect(b.status).toBe(409);
      else expect([a.status, b.status]).toEqual([400, round % 2 === 0 ? 200 : 201]);
      expect(await members(tenant)).toEqual(accepted ? [ids.other] : []);
    }
  });
});

describe("first owner: without the table or its grants", () => {
  test("with INSERT taken away, nothing new is sent and a link already sent is still checked", async () => {
    const [tenant, sent] = [await shop(), await shop()];
    await invite(sent, address("other")).expect(201);
    const token = lastToken();
    await invite(tenant, address("other")).expect(201);
    await join(tenant, "olive");
    await admin().query(`REVOKE INSERT ON support_owner_invitations FROM ${APP_ROLE_NAME}`);
    try {
      const paused = await shop();
      await invite(paused, address("olive")).expect(503);
      expect((await accept(lastToken())).status).toBe(400);
      await read(sent).expect(200);
      await cancel(sent).expect(200);
      expect((await accept(token)).status).toBe(400);
    } finally {
      await admin().query(`GRANT INSERT ON support_owner_invitations TO ${APP_ROLE_NAME}`);
    }
    expect(await members(tenant)).toEqual([ids.olive]);
  });

  test("on a database without the table: 503, and an ordinary invitation is still accepted", async () => {
    const tenant = await shop();
    const ordinary = await ordinaryInvitation(tenant, address("olive"));
    await admin().query(`ALTER TABLE support_owner_invitations RENAME TO support_owner_invitations_away`);
    try {
      await read(tenant).expect(503);
      expect((await accept(ordinary)).status).toBeLessThan(300);
    } finally {
      await admin().query(`ALTER TABLE support_owner_invitations_away RENAME TO support_owner_invitations`);
    }
  });

  test("503 on the new routes, while an ordinary invitation is still accepted", async () => {
    const tenant = await shop();
    const ordinary = await ordinaryInvitation(tenant, address("olive"));
    await admin().query(`REVOKE ALL ON support_owner_invitations FROM ${APP_ROLE_NAME}`);
    try {
      expect(code(await read(tenant).expect(503))).toBe("first_owner_unavailable");
      await invite(tenant, address("olive")).expect(503);
      await cancel(tenant).expect(503);
      expect((await accept(ordinary)).status).toBeLessThan(300);
    } finally {
      await admin().query(`GRANT SELECT, INSERT ON support_owner_invitations TO ${APP_ROLE_NAME}`);
    }
    expect(await members(tenant)).toEqual([ids.olive]);
  });
});
