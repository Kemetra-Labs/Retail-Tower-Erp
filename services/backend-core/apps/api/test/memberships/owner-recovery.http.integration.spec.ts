/**
 * RTV-58 — restoring a lost owner end to end (`owner-recovery.openapi.yaml`): who may, the proof, the
 * wait, everyone who can stop it, sending again, the checks at accept, the cooling-off, the notices,
 * the audit rows, and the 503 without the table's permission.
 *
 * Real PostgreSQL (all migrations) and the production modules; the domain pool is the NOBYPASSRLS
 * `app_test` role. Only Redis, email and the async audit enqueuer are substituted. The clock is moved
 * by rewriting rows with the triggers off.
 */
import "reflect-metadata";

import { randomUUID } from "node:crypto";

import { hashPassword } from "@data-pulse-2/auth";
import { SUPPORT_NOTICES_ALIVE_KEY } from "@data-pulse-2/shared";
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
import { PlatformSupportSessionsModule } from "../../src/platform-support-sessions/platform-support-sessions.module";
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

let senderAlive = true;
class FakeRedis implements RedisLike {
  async incrWindow(): Promise<{ count: number; ttlMs: number }> { return { count: 1, ttlMs: -1 }; }
  async pttl(): Promise<number> { return -1; }
  async decr(): Promise<number> { return 0; }
  async del(): Promise<number> { return 0; }
  async get(key: string): Promise<string | null> { return senderAlive && key === SUPPORT_NOTICES_ALIVE_KEY ? "1" : null; }
}
const sent: Array<{ email: string; rawToken: string; tenantId: string }> = [];
class CapturingEmail extends NoOpEmailJobEnqueuer {
  override async enqueueInvitation(job: { email: string; rawToken: string; tenantId: string }): Promise<void> {
    sent.push(job);
  }
}

const PASSWORD = "Rtv58-Password-ok!";
const PEOPLE = ["staff", "staff2", "nameless", "lost", "partner", "admin", "manager", "fresh", "spare"] as const;
type Person = (typeof PEOPLE)[number];
const ids = Object.fromEntries(PEOPLE.map((who) => [who, randomUUID()])) as Record<Person, string>;
const address = (who: Person): string => `${who}.recovery@example.com`;
const PROOF = { number_on_file: true, called_back: true, documents: ["tax_card"] };
const REASON = "Phone stolen and mailbox closed";

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let skipped = false;
const cookies = {} as Record<Person, string>;
const valid = {} as Record<"list" | "one" | "shop" | "shopList" | "audit", ValidateFunction>;

const admin = (): PgTestEnv["admin"] => env!.admin;
const http = (): ReturnType<typeof request> => request(app!.getHttpServer());
const code = (res: request.Response): string | undefined => (res.body as { error?: { code?: string } }).error?.code;
const url = (shop: string, tail = ""): string => `/api/v1/platform/tenants/${shop}/owner-recoveries${tail}`;
const SHOP_URL = "/api/v1/support-access/owner-recoveries";
const post = (who: Person, path: string, body: object = {}): request.Test =>
  http().post(path).set("Cookie", cookies[who]).set(SAME_ORIGIN).set("x-request-id", randomUUID()).send(body);
const list = (shop: string, who: Person = "staff"): request.Test => http().get(url(shop)).set("Cookie", cookies[who]);
const start = (shop: string, over: object = {}, who: Person = "staff"): request.Test =>
  post(who, url(shop), { lost_owner_user_id: ids.lost, new_owner_email: address("fresh"), reason: REASON, proof: PROOF, ...over });
const complete = (shop: string, id: string, who: Person = "staff2"): request.Test => post(who, url(shop, `/${id}/complete`));
const cancel = (shop: string, id: string, who: Person = "staff2"): request.Test => post(who, url(shop, `/${id}/cancel`));
const accept = (token = sent.at(-1)!.rawToken): request.Test =>
  http().post("/api/v1/invitations/accept").set(SAME_ORIGIN).send({ token });

/** Run SQL with every trigger off. */
async function pastTheGuard(sql: string, params: unknown[] = []): Promise<void> {
  const client = await admin().connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(sql, params);
    await client.query("COMMIT");
  } finally {
    client.release();
  }
}
/** A shop with these members; every session is older than what a test starts in it. */
async function shop(members: Partial<Record<Person, string>> = { lost: "owner", partner: "owner" }): Promise<string> {
  const id = randomUUID();
  await admin().query(`INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'Nile Shop')`, [id, `or-${id}`]);
  await admin().query(
    `INSERT INTO roles (id, tenant_id, code, name) SELECT gen_random_uuid(), $1, c, c FROM unnest(ARRAY['owner','tenant_admin','store_manager']) c`,
    [id],
  );
  for (const [who, role] of Object.entries(members)) {
    await admin().query(
      `INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind)
       SELECT gen_random_uuid(), $1, $2, id, 'all' FROM roles WHERE tenant_id = $1 AND code = $3`,
      [id, ids[who as Person], role],
    );
  }
  await admin().query(`UPDATE sessions SET issued_at = now() - interval '3 hours', last_seen_at = now() - interval '2 hours', revoked_at = NULL`);
  return id;
}
/** Everyone was told `hours` ago. */
async function told(id: string, hours: number): Promise<void> {
  await pastTheGuard(`UPDATE support_owner_recoveries SET started_at = started_at - make_interval(hours => $2::int) WHERE id = $1`, [id, hours]);
  await pastTheGuard(
    `UPDATE support_access_notices SET state = 'sent', attempts = 1, first_attempt_at = t, last_attempt_at = t, sent_at = t
       FROM (SELECT now() - make_interval(hours => $2::int) AS t) x WHERE recovery_id = $1 AND subject_type = 'recovery_started'`,
    [id, hours],
  );
  await admin().query(`UPDATE sessions SET issued_at = now() - interval '900 hours', last_seen_at = now() - interval '900 hours' WHERE user_id = ANY($1)`, [
    [ids.lost, ids.partner],
  ]);
  await pastTheGuard(
    `UPDATE memberships SET updated_at = now() - interval '900 hours' WHERE tenant_id = (SELECT tenant_id FROM support_owner_recoveries WHERE id = $1)`, [id],
  );
}
/** `spare`, who was not told, becomes a member. */
async function joins(tenant: string, role: string): Promise<void> {
  await admin().query(
    `INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind)
     SELECT gen_random_uuid(), $1, $2, id, 'all' FROM roles WHERE tenant_id = $1 AND code = $3`, [tenant, ids.spare, role],
  );
}
async function ready(tenant: string, hours = 24, over: object = {}): Promise<string> {
  const id = (await start(tenant, over).expect(201)).body.id as string;
  await told(id, hours);
  return id;
}
async function sentTo(tenant: string): Promise<string> {
  const id = await ready(tenant);
  await complete(tenant, id).expect(200);
  return id;
}
async function newest(tenant: string): Promise<{ status: string; end_reason: string | null }> {
  return (await list(tenant).expect(200)).body.items[0];
}
async function notices(id: string): Promise<string[]> {
  const { rows } = await admin().query<{ n: string }>(
    `SELECT subject_type || ':' || recipient_user_id AS n FROM support_access_notices WHERE recovery_id = $1 ORDER BY 1`, [id],
  );
  return rows.map((row) => row.n);
}
async function auditOf(id: string): Promise<Array<{ action: string; actor: Person | undefined; metadata: Record<string, unknown> }>> {
  const { rows } = await admin().query(
    `SELECT action, actor_user_id, target_type, metadata FROM audit_events WHERE target_id = $1 ORDER BY occurred_at, id`, [id],
  );
  for (const row of rows) {
    expect(row.target_type).toBe("owner_recovery");
    expect(valid.audit(row.metadata)).toBe(true);
  }
  return rows.map((row) => ({
    action: row.action.replace("platform.owner_recovery.", ""),
    actor: PEOPLE.find((who) => ids[who] === row.actor_user_id),
    metadata: row.metadata,
  }));
}
async function owners(tenant: string): Promise<string[]> {
  const { rows } = await admin().query<{ user_id: string }>(
    `SELECT m.user_id FROM memberships m JOIN roles r ON r.id = m.role_id WHERE m.tenant_id = $1 AND r.code = 'owner' AND m.revoked_at IS NULL`, [tenant],
  );
  return rows.map((row) => row.user_id).sort();
}
const inShop = async (who: Person, tenant: string): Promise<void> => {
  await admin().query(`UPDATE sessions SET active_tenant_id = $1 WHERE user_id = $2`, [tenant, ids[who]]);
};
/** Sets a value for the time of `run`. */
async function during(on: string, off: string, run: () => Promise<void>): Promise<void> {
  await pastTheGuard(on);
  try {
    await run();
  } finally {
    await pastTheGuard(off);
  }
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
  for (const who of PEOPLE) {
    await admin().query(`INSERT INTO users (id, email, password_hash, display_name, is_platform_admin) VALUES ($1, $2, $3, $4, $5)`, [
      ids[who], address(who), hash, who === "nameless" ? null : who, who.startsWith("staff") || who === "nameless",
    ]);
  }
  const moduleRef = await Test.createTestingModule({
    imports: [AuthModule, ContextModule, AuditModule, TenantsModule, MembershipsModule, PlatformSupportSessionsModule],
  })
    .overrideProvider(PG_POOL).useValue(env.app)
    .overrideProvider(AUTH_LOOKUP_POOL).useValue(env.admin)
    .overrideProvider(REDIS_CLIENT).useValue(new FakeRedis())
    .overrideProvider(EMAIL_JOB_ENQUEUER).useValue(new CapturingEmail())
    .overrideProvider(AUDIT_JOB_ENQUEUER).useValue(new NoOpAuditJobEnqueuer())
    .compile();
  app = moduleRef.createNestApplication({ logger: false });
  app.use(cookieParser());
  app.useGlobalInterceptors(new RequestIdInterceptor());
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalPipes(new ZodValidationPipe());
  // Listening once: supertest otherwise opens and closes the server per request, which breaks races.
  await app.listen(0);
  for (const who of PEOPLE) {
    const res = await http().post("/api/v1/auth/signin").send({ email: address(who), password: PASSWORD }).expect(200);
    cookies[who] = ([] as string[]).concat(res.headers["set-cookie"] ?? []).find((c) => c.startsWith("dp2_session="))!.split(";")[0]!;
  }
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema(loadOpenApiContracts().find((c) => c.id === "owner-recovery.openapi")!.document as object, "or");
  const names = { list: "OwnerRecoveryList", one: "OwnerRecovery", shop: "ShopOwnerRecovery", shopList: "ShopOwnerRecoveryList", audit: "OwnerRecoveryAuditMetadata" };
  for (const [key, name] of Object.entries(names)) valid[key as keyof typeof names] = ajv.compile({ $ref: `or#/components/schemas/${name}` });
}, 240_000);

afterAll(async () => {
  await app?.close().catch(() => undefined);
  if (env) await stopPgEnv(env);
}, 60_000);

const savedSwitch = process.env["SUPPORT_NOTICES_ENABLED"];
afterAll(() => {
  if (savedSwitch === undefined) delete process.env["SUPPORT_NOTICES_ENABLED"];
  else process.env["SUPPORT_NOTICES_ENABLED"] = savedSwitch;
});

beforeEach(() => {
  process.env["SUPPORT_NOTICES_ENABLED"] = "true";
  sent.length = 0;
  senderAlive = true;
});

/** `it`, skipped only where Docker is missing and that is allowed. */
const test = (name: string, run: () => Promise<void>): void => {
  it(name, async () => {
    if (!skipped) await run();
  });
};

describe("owner recovery: the normal path", () => {
  test("start, wait, send, accept: the new owner joins beside the old one and everyone is told each time", async () => {
    const tenant = await shop({ lost: "owner", admin: "tenant_admin", manager: "store_manager" });
    const before = (await list(tenant).expect(200)).body;
    expect(before).toEqual({ items: [], owners: [{ user_id: ids.lost, name: "lost", email: address("lost") }] });

    const made = await start(tenant, { new_owner_email: ` ${address("fresh").toUpperCase()} `, ticket_ref: "T-1" }).expect(201);
    expect(valid.one(made.body)).toBe(true);
    expect(made.body).toMatchObject({
      status: "waiting", wait_hours: 24, ready_at: null, new_owner_email: address("fresh"), ticket_ref: "T-1", proof: PROOF,
      lost_owner_name: "lost", started_by_name: "staff",
    });
    const id = made.body.id as string;
    expect(await notices(id)).toEqual([`recovery_started:${ids.admin}`, `recovery_started:${ids.lost}`].sort());
    expect(code(await complete(tenant, id).expect(409))).toBe("owner_recovery_not_ready");
    await told(id, 23);
    expect(code(await complete(tenant, id).expect(409))).toBe("owner_recovery_not_ready");
    expect(sent).toEqual([]);
    await told(id, 24);
    expect(await newest(tenant)).toMatchObject({ status: "ready" });

    const done = await complete(tenant, id).expect(200);
    expect(valid.one(done.body)).toBe(true);
    expect(done.body.status).toBe("completed");
    expect(JSON.stringify(done.body)).not.toContain(sent[0]!.rawToken);
    expect(sent).toEqual([{ email: address("fresh"), rawToken: expect.any(String), tenantId: tenant }]);

    expect((await accept()).status).toBeLessThan(300);
    expect(await owners(tenant)).toEqual([ids.lost, ids.fresh].sort());
    const after = (await list(tenant).expect(200)).body;
    expect(valid.list(after)).toBe(true);
    expect(after.items).toMatchObject([{ status: "accepted", new_owner_email: null }]);
    expect(await notices(id)).toHaveLength(6);
    const rows = await auditOf(id);
    expect(rows.map((row) => [row.action, row.actor])).toEqual([["started", "staff"], ["completed", "staff2"], ["accepted", "fresh"]]);
    expect(rows[0]!.metadata).toEqual({ recovery_id: id, wait_hours: 24, called_back: true, documents: ["tax_card"] });
    expect(JSON.stringify(rows)).not.toMatch(/example\.com|Phone stolen/);
  });

  test("72 hours when nobody else can object", async () => {
    const tenant = await shop({ lost: "owner", manager: "store_manager" });
    const id = await ready(tenant, 71);
    expect(code(await complete(tenant, id).expect(409))).toBe("owner_recovery_not_ready");
    await told(id, 72);
    await complete(tenant, id).expect(200);
  });

  test("sending again gives a new link to the same address and stops the old one", async () => {
    const tenant = await shop();
    const id = await sentTo(tenant);
    const first = sent[0]!.rawToken;
    await complete(tenant, id, "staff").expect(200);
    expect(sent.map((mail) => mail.email)).toEqual([address("fresh"), address("fresh")]);
    expect((await accept(first)).status).toBe(400);
    expect((await accept()).status).toBeLessThan(300);
    expect((await auditOf(id)).map((row) => row.metadata["resent"])).toEqual([undefined, false, true, undefined]);
    expect((await notices(id)).filter((n) => n.startsWith("recovery_completed"))).toHaveLength(2);
  });
});

describe("owner recovery: refusals at the start", () => {
  test("only staff with a session, from a trusted origin, with a full proof", async () => {
    const tenant = await shop();
    await http().get(url(tenant)).expect(401);
    await list(tenant, "partner").expect(403);
    await start(tenant, {}, "partner").expect(403);
    const foreign = await http().post(url(tenant)).set("Cookie", cookies.staff).set("Origin", "https://evil.example").send({});
    expect([foreign.status, code(foreign)]).toEqual([403, "origin_rejected"]);
    const id = randomUUID();
    for (const path of [url(tenant, `/${id}/complete`), url(tenant, `/${id}/cancel`), `${SHOP_URL}/${id}/cancel`]) {
      expect(code(await http().post(path).set("Cookie", cookies.staff).set("Origin", "https://evil.example").send({}).expect(403))).toBe("origin_rejected");
      await http().post(path).set("Authorization", "Bearer something").set(SAME_ORIGIN).send({}).expect(401);
    }
    for (const over of [
      { proof: { ...PROOF, called_back: false } },
      { proof: { number_on_file: false, called_back: false, documents: ["lease"] } },
      { proof: { number_on_file: false, called_back: false, documents: ["lease", "lease"] } },
      { proof: { number_on_file: false, called_back: true, documents: ["lease", "tax_card"] } },
      { proof: { ...PROOF, documents: [] } },
      { proof: { ...PROOF, copy: "scan.png" } },
      { reason: "short" },
      { new_owner_email: "nobody" },
    ]) {
      await start(tenant, over).expect(400);
    }
    await start(randomUUID()).expect(404);
    await list(randomUUID()).expect(404);
    expect((await list(tenant)).body.items).toEqual([]);
  });

  test("each reason has its own code, and nothing is written", async () => {
    const tenant = await shop({ lost: "owner", partner: "owner", admin: "tenant_admin" });
    await admin().query(`UPDATE memberships SET revoked_at = now() WHERE tenant_id = $1 AND user_id = $2`, [tenant, ids.partner]);
    const cases: Array<[object, string, Person?]> = [
      [{ lost_owner_user_id: ids.admin }, "lost_owner_not_active"],
      [{ lost_owner_user_id: ids.partner }, "lost_owner_not_active"],
      [{ new_owner_email: address("staff2") }, "staff_account_not_allowed"],
      [{ new_owner_email: address("lost") }, "address_was_member"],
      [{ new_owner_email: address("partner") }, "address_was_member"],
      [{}, "staff_name_required", "nameless"],
    ];
    for (const [over, expected, who] of cases) expect(code(await start(tenant, over, who).expect(409))).toBe(expected);
    senderAlive = false;
    expect(code(await start(tenant).expect(503))).toBe("support_notices_unavailable");
    senderAlive = true;
    await admin().query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [tenant]);
    expect(code(await start(tenant).expect(409))).toBe("tenant_not_active");
    await admin().query(`UPDATE tenants SET status = 'active' WHERE id = $1`, [tenant]);
    expect((await list(tenant)).body.items).toEqual([]);
    await start(tenant).expect(201);
    expect(code(await start(tenant).expect(409))).toBe("owner_recovery_already_open");
  });

  test("not within minutes of an owner's visit: the next ones might not be recorded", async () => {
    const tenant = await shop();
    const seen = (minutes: number): Promise<unknown> =>
      admin().query(`UPDATE sessions SET last_seen_at = now() - make_interval(mins => $2::int) WHERE user_id = $1`, [ids.partner, minutes]);
    await seen(4);
    expect(code(await start(tenant).expect(409))).toBe("owner_recently_active");
    await seen(7);
    const id = (await start(tenant).expect(201)).body.id as string;
    // From here on every visit is written down.
    await inShop("partner", tenant);
    await http().get(SHOP_URL).set("Cookie", cookies.partner).expect(200);
    expect(code(await complete(tenant, id).expect(409))).toBe("owner_recovery_closed");
    expect(await newest(tenant)).toMatchObject({ status: "ended", end_reason: "owner_signed_in" });
  });

  test("two starts at once: one recovery", async () => {
    const tenant = await shop();
    const both = await Promise.all([start(tenant), start(tenant, {}, "staff2")]);
    expect(both.map((res) => res.status).sort()).toEqual([201, 409]);
  });
});

describe("owner recovery: stopping it", () => {
  test("an owner or admin of the shop sees it without the new address, and cancels it", async () => {
    const tenant = await shop({ lost: "owner", admin: "tenant_admin", manager: "store_manager" });
    const id = await sentTo(tenant);
    await inShop("admin", tenant);
    await inShop("manager", tenant);
    const seen = await http().get(SHOP_URL).set("Cookie", cookies.admin).expect(200);
    expect(valid.shopList(seen.body)).toBe(true);
    expect(seen.body.items).toMatchObject([{ id, status: "completed", lost_owner_name: "lost", started_by_name: "staff" }]);
    expect(JSON.stringify(seen.body)).not.toMatch(/fresh|Phone stolen|tax_card/);
    await http().get(SHOP_URL).set("Cookie", cookies.manager).expect(403);
    await post("manager", `${SHOP_URL}/${id}/cancel`).expect(403);

    const ended = await post("admin", `${SHOP_URL}/${id}/cancel`).expect(200);
    expect(valid.shop(ended.body)).toBe(true);
    expect(ended.body).toMatchObject({ status: "ended", end_reason: "cancelled_by_shop" });
    expect(code(await post("admin", `${SHOP_URL}/${id}/cancel`).expect(409))).toBe("owner_recovery_closed");
    expect((await admin().query(`SELECT status FROM invitations WHERE tenant_id = $1`, [tenant])).rows).toEqual([{ status: "revoked" }]);
    expect((await accept()).status).toBe(400);
    expect(code(await complete(tenant, id).expect(409))).toBe("owner_recovery_closed");
    expect(await owners(tenant)).toEqual([ids.lost]);
    expect((await auditOf(id)).at(-1)).toMatchObject({ action: "ended", actor: "admin", metadata: { end_reason: "cancelled_by_shop" } });
    // Another try, to the same address, works although the first link was never used.
    await sentTo(tenant);
  });

  test("staff may not use the shop's side, nor a shop another shop's", async () => {
    const [tenant, other] = [await shop({ lost: "owner", staff2: "owner" }), await shop({ partner: "owner" })];
    const id = (await start(tenant).expect(201)).body.id as string;
    await inShop("staff2", tenant);
    await inShop("partner", other);
    await http().get(SHOP_URL).set("Cookie", cookies.staff2).expect(403);
    await post("staff2", `${SHOP_URL}/${id}/cancel`).expect(403);
    await post("partner", `${SHOP_URL}/${id}/cancel`).expect(404);
    await cancel(other, id).expect(404);
    await complete(other, id).expect(404);
    expect(await newest(tenant)).toMatchObject({ status: "waiting" });
  });

  test("any staff member cancels it", async () => {
    const tenant = await shop();
    const id = await sentTo(tenant);
    expect((await cancel(tenant, id).expect(200)).body).toMatchObject({ status: "ended", end_reason: "cancelled_by_staff", new_owner_email: null });
    expect((await accept()).status).toBe(400);
    expect(code(await cancel(tenant, id).expect(409))).toBe("owner_recovery_closed");
  });

  /** What happens after the start, and the ending it causes; checked at complete, then at accept. */
  const endings: Array<[string, string, (tenant: string) => Promise<void>]> = [
    ["an owner who was told signs in", "owner_signed_in", async () => {
      await http().post("/api/v1/auth/signin").send({ email: address("partner"), password: PASSWORD }).expect(200);
    }],
    ["the lost owner uses an old session", "owner_signed_in", async () => {
      await admin().query(`UPDATE sessions SET last_seen_at = now() WHERE user_id = $1`, [ids.lost]);
    }],
    ["the owner who signed in is revoked at once", "members_changed", async (tenant) => {
      await admin().query(`UPDATE sessions SET last_seen_at = now(), revoked_at = NULL WHERE user_id = $1`, [ids.partner]);
      await admin().query(`UPDATE memberships SET revoked_at = now() WHERE tenant_id = $1 AND user_id = $2`, [tenant, ids.partner]);
    }],
    ["the lost owner loses the role", "members_changed", async (tenant) => {
      await admin().query(`UPDATE memberships SET revoked_at = now() WHERE tenant_id = $1 AND user_id = $2`, [tenant, ids.lost]);
    }],
    ["another owner joins, with nobody told of it", "members_changed", (tenant) => joins(tenant, "owner")],
    ["the tenant is suspended behind the API's back", "tenant_suspended", async (tenant) => {
      await admin().query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [tenant]);
    }],
  ];
  endings.push(["an owner signed in and out again", "owner_signed_in", async () => {
    await admin().query(`UPDATE sessions SET last_seen_at = now(), revoked_at = now() WHERE user_id = $1`, [ids.partner]);
  }]);
  for (const [name, reason, happens] of endings) {
    test(`${name}: ${reason}, at complete and at accept`, async () => {
      const first = await shop();
      const id = await ready(first);
      await happens(first);
      expect(code(await complete(first, id).expect(409))).toBe("owner_recovery_closed");
      expect(sent).toEqual([]);
      expect(await newest(first)).toMatchObject({ status: "ended", end_reason: reason });
      expect((await auditOf(id)).at(-1)).toMatchObject({ action: "ended", metadata: { end_reason: reason } });

      const second = await shop();
      const recovery = await sentTo(second);
      await happens(second);
      expect((await accept()).status).toBe(400);
      expect(await owners(second)).not.toContain(ids.fresh);
      // Recorded by the refusal itself, naming nobody.
      const { rows } = await admin().query(`SELECT end_reason FROM support_owner_recoveries WHERE tenant_id = $1`, [second]);
      expect(rows).toEqual([{ end_reason: reason }]);
      expect((await auditOf(recovery)).at(-1)).toMatchObject({ action: "ended", actor: undefined });
      // Undoing it does not bring the link back.
      await admin().query(`UPDATE memberships SET revoked_at = NULL WHERE tenant_id = $1`, [second]);
      await admin().query(`UPDATE tenants SET status = 'active' WHERE id = $1`, [second]);
      expect((await accept()).status).toBe(400);
      expect(await newest(second)).toMatchObject({ status: "ended", end_reason: reason });
    });
  }

  test("an admin who was told: losing the role ends it, also when it was given back", async () => {
    const setRole = (tenant: string, role: string): Promise<unknown> =>
      admin().query(
        `UPDATE memberships m SET updated_at = now(), role_id = r.id FROM roles r
          WHERE m.tenant_id = $1 AND m.user_id = $2 AND r.tenant_id = $1 AND r.code = $3`, [tenant, ids.admin, role],
      );
    for (const back of [false, true]) {
      const tenant = await shop({ lost: "owner", admin: "tenant_admin" });
      const id = await ready(tenant);
      await setRole(tenant, "store_manager");
      if (back) await setRole(tenant, "tenant_admin");
      expect(code(await complete(tenant, id).expect(409))).toBe("owner_recovery_closed");
      expect(await newest(tenant)).toMatchObject({ end_reason: "members_changed" });
    }
  });

  test("someone who joined as admin after the start neither counts nor stops it", async () => {
    const tenant = await shop();
    const id = await ready(tenant);
    await joins(tenant, "tenant_admin");
    await admin().query(`UPDATE sessions SET last_seen_at = now() WHERE user_id = $1`, [ids.spare]);
    await complete(tenant, id).expect(200);
  });

  test("it lapses: 7 days after it was ready, 14 days when nobody was told, 7 days after its link", async () => {
    const [late, untold, unused] = [await shop(), await shop(), await shop()];
    const lateId = await ready(late, 24 + 7 * 24 + 1);
    const untoldId = (await start(untold).expect(201)).body.id as string;
    await pastTheGuard(`UPDATE support_owner_recoveries SET started_at = now() - interval '337 hours' WHERE id = $1`, [untoldId]);
    const unusedId = await sentTo(unused);
    await admin().query(`UPDATE invitations SET expires_at = now() - interval '1 minute' WHERE tenant_id = $1`, [unused]);
    await inShop("partner", late);
    await admin().query(`UPDATE sessions SET issued_at = now() - interval '900 hours', last_seen_at = now() - interval '900 hours' WHERE user_id = ANY($1)`, [[ids.lost, ids.partner]]);
    for (const [tenant, id] of [[late, lateId], [untold, untoldId], [unused, unusedId]] as const) {
      expect(code(await complete(tenant, id).expect(409))).toBe("owner_recovery_closed");
      expect(await newest(tenant)).toMatchObject({ status: "ended", end_reason: "lapsed" });
      await start(tenant).expect(201);
    }
  });

  test("an email taken after 14 days does not bring it back", async () => {
    const tenant = await shop();
    const id = await ready(tenant, 30);
    await pastTheGuard(`UPDATE support_owner_recoveries SET started_at = now() - interval '370 hours' WHERE id = $1`, [id]);
    expect(await newest(tenant)).toMatchObject({ status: "ended", end_reason: "lapsed" });
    expect(code(await complete(tenant, id).expect(409))).toBe("owner_recovery_closed");
  });

  test("a lapsed one is not cancelled: it is closed already", async () => {
    const tenant = await shop({ lost: "owner", partner: "owner", admin: "tenant_admin" });
    const id = await ready(tenant, 24 + 7 * 24 + 1);
    expect(code(await cancel(tenant, id).expect(409))).toBe("owner_recovery_closed");
    await inShop("admin", tenant);
    expect(code(await post("admin", `${SHOP_URL}/${id}/cancel`).expect(409))).toBe("owner_recovery_closed");
    await list(tenant).set("x-request-id", id).expect(200);
    const { rows } = await admin().query(`SELECT request_id FROM audit_events WHERE target_id = $1 AND action LIKE '%.ended'`, [id]);
    expect(rows).toEqual([{ request_id: id }]);
  });

  test("the shop reads a lapsed one as ended before anyone recorded it", async () => {
    const tenant = await shop();
    await ready(tenant, 24 + 7 * 24 + 1);
    await inShop("partner", tenant);
    // The visit itself: a session this old would be refused.
    await admin().query(`UPDATE sessions SET last_seen_at = now(), issued_at = now() WHERE user_id = $1`, [ids.partner]);
    const seen = await http().get(SHOP_URL).set("Cookie", cookies.partner).expect(200);
    expect(seen.body.items).toMatchObject([{ status: "ended", end_reason: "lapsed" }]);
  });

  test("suspending or deleting the tenant ends it, and so does the reactivation of one left open", async () => {
    const [paused, gone, left] = [await shop(), await shop(), await shop()];
    const opened = [await sentTo(paused), await ready(gone), await ready(left)];
    const patch = (tenant: string, status: string): request.Test =>
      http().patch(`/api/v1/tenants/${tenant}`).set("Cookie", cookies.staff).set(SAME_ORIGIN).send({ status });
    await patch(paused, "suspended").expect(200);
    await patch(paused, "active").expect(200);
    expect((await accept()).status).toBe(400);
    await http().delete(`/api/v1/tenants/${gone}`).set("Cookie", cookies.staff).set(SAME_ORIGIN).expect(204);
    await admin().query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [left]);
    await patch(left, "active").expect(200);
    expect((await admin().query(`SELECT status FROM invitations WHERE tenant_id = $1`, [paused])).rows).toEqual([{ status: "revoked" }]);
    const { rows } = await admin().query(`SELECT end_reason FROM support_owner_recoveries WHERE id = ANY($1)`, [opened]);
    expect(rows).toEqual(Array(3).fill({ end_reason: "tenant_suspended" }));
  });
});

describe("owner recovery: at accept", () => {
  test("refused for an invitee who became staff or a member meanwhile", async () => {
    const [promoted, joined] = [await shop(), await shop()];
    await sentTo(promoted);
    await during(
      `UPDATE users SET is_platform_admin = true WHERE id = '${ids.fresh}'`,
      `UPDATE users SET is_platform_admin = false WHERE id = '${ids.fresh}'`,
      async () => expect((await accept()).status).toBe(400),
    );
    const id = await sentTo(joined);
    await admin().query(
      `INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind, revoked_at)
       SELECT gen_random_uuid(), $1, $2, id, 'all', now() FROM roles WHERE tenant_id = $1 AND code = 'store_manager'`, [joined, ids.fresh],
    );
    expect((await accept()).status).toBe(400);
    expect(code(await complete(joined, id).expect(409))).toBe("address_was_member");
  });

  test("complete looks at the address again: staff now, or invited the ordinary way", async () => {
    const tenant = await shop();
    const id = await ready(tenant);
    await during(
      `UPDATE users SET is_platform_admin = true WHERE id = '${ids.fresh}'`,
      `UPDATE users SET is_platform_admin = false WHERE id = '${ids.fresh}'`,
      async () => expect(code(await complete(tenant, id).expect(409))).toBe("staff_account_not_allowed"),
    );
    await admin().query(
      `INSERT INTO invitations (id, tenant_id, email, role_id, store_access_kind, invited_by_user_id, token_hash, expires_at)
       SELECT gen_random_uuid(), $1, $2, id, 'all', $3, sha256('another link'), now() + interval '1 day'
         FROM roles WHERE tenant_id = $1 AND code = 'store_manager'`, [tenant, address("fresh"), ids.lost],
    );
    expect(code(await complete(tenant, id).expect(409))).toBe("invitation_already_pending");
    await admin().query(`DELETE FROM invitations WHERE tenant_id = $1`, [tenant]);
    expect(sent).toEqual([]);
    await complete(tenant, id).expect(200);
  });

  test("an accept waits for whoever holds the tenant or the recovery, then sees what they did", async () => {
    const holds: Array<[string, string]> = [
      ["SELECT 1 FROM tenants WHERE id = $1 FOR NO KEY UPDATE", "UPDATE tenants SET status = 'suspended' WHERE id = $1"],
      [
        "SELECT 1 FROM support_owner_recoveries WHERE tenant_id = $1 FOR UPDATE",
        "UPDATE support_owner_recoveries SET ended_at = now(), end_reason = 'lapsed', new_owner_email = NULL WHERE tenant_id = $1",
      ],
    ];
    for (const [hold, change] of holds) {
      const tenant = await shop();
      await sentTo(tenant);
      const other = await admin().connect();
      try {
        await other.query("BEGIN");
        await other.query("SELECT set_config('app.is_platform_admin', 'true', true), set_config('app.current_tenant', $1, true)", [tenant]);
        await other.query(hold, [tenant]);
        let answered = false;
        const pending = accept().then((res) => { answered = true; return res; });
        await new Promise((resolve) => setTimeout(resolve, 400));
        expect(answered).toBe(false);
        await other.query(change, [tenant]);
        await other.query("COMMIT");
        expect((await pending).status).toBe(400);
      } finally {
        other.release();
      }
      expect(await owners(tenant)).not.toContain(ids.fresh);
    }
  });

  test("accept against the shop's cancel: exactly one wins", async () => {
    for (let round = 0; round < 4; round += 1) {
      const tenant = await shop({ lost: "owner", admin: "tenant_admin" });
      const id = await sentTo(tenant);
      await inShop("admin", tenant);
      const [a, b] = await Promise.all([accept(), post("admin", `${SHOP_URL}/${id}/cancel`)]);
      expect([a.status < 300, b.status]).toEqual([a.status < 300, a.status < 300 ? 409 : 200]);
      expect((await owners(tenant)).includes(ids.fresh)).toBe(a.status < 300);
    }
  });

  test("accept against cancel, a second send and a suspension: exactly one wins", async () => {
    for (let round = 0; round < 6; round += 1) {
      const tenant = await shop();
      const id = await sentTo(tenant);
      const against = [
        () => cancel(tenant, id),
        () => complete(tenant, id),
        () => http().patch(`/api/v1/tenants/${tenant}`).set("Cookie", cookies.staff).set(SAME_ORIGIN).send({ status: "suspended" }),
      ][round % 3]!;
      const [a, b] = await Promise.all([accept(sent.at(-1)!.rawToken), against()]);
      const won = a.status < 300;
      expect([a.status < 300 || a.status === 400, b.status]).toEqual([true, won && round % 3 !== 2 ? 409 : 200]);
      expect((await owners(tenant)).includes(ids.fresh)).toBe(won);
      const { rows } = await admin().query(`SELECT accepted_at IS NOT NULL AS accepted FROM support_owner_recoveries WHERE id = $1`, [id]);
      expect(rows).toEqual([{ accepted: won }]);
    }
  });

  test("for 7 days the staff who started or completed it get no approval; another one does", async () => {
    const tenant = await shop();
    const id = await sentTo(tenant);
    expect((await accept()).status).toBeLessThan(300);
    await inShop("fresh", tenant);
    const ask = async (who: Person): Promise<string> =>
      (await post(who, "/api/v1/platform/support-access", { tenant_id: tenant, kind: "view", reason: REASON }).expect(201)).body.id;
    const approve = (grant: string): request.Test => post("fresh", `/api/v1/support-access/${grant}/approve`, { duration_hours: 1 });
    const [byStarter, byCompleter] = [await ask("staff"), await ask("staff2")];
    expect(code(await approve(byStarter).expect(409))).toBe("recovery_cooling_off");
    expect(code(await approve(byCompleter).expect(409))).toBe("recovery_cooling_off");
    await pastTheGuard(`UPDATE support_owner_recoveries SET completed_by_user_id = started_by_user_id WHERE id = $1`, [id]);
    await admin().query(`UPDATE invitations SET invited_by_user_id = $2 WHERE tenant_id = $1`, [tenant, ids.staff]);
    await approve(byCompleter).expect(200);
    await pastTheGuard(`UPDATE support_owner_recoveries SET accepted_at = now() - interval '169 hours' WHERE id = $1`, [id]);
    await approve(byStarter).expect(200);
  });

  test("the cooling-off includes whoever sent the link used, and needs no permission on notices", async () => {
    const tenant = await shop();
    const id = (await start(tenant).expect(201)).body.id as string;
    await told(id, 24);
    await complete(tenant, id, "staff").expect(200);
    await complete(tenant, id, "staff2").expect(200);
    expect((await accept()).status).toBeLessThan(300);
    await inShop("fresh", tenant);
    const grant = (await post("staff2", "/api/v1/platform/support-access", { tenant_id: tenant, kind: "view", reason: REASON }).expect(201)).body.id;
    await during(
      `REVOKE INSERT ON support_access_notices FROM ${APP_ROLE_NAME}`,
      `GRANT INSERT ON support_access_notices TO ${APP_ROLE_NAME}`,
      async () => {
        const res = await post("fresh", `/api/v1/support-access/${grant}/approve`, { duration_hours: 1 }).expect(409);
        expect(code(res)).toBe("recovery_cooling_off");
      },
    );
  });

  test("an owner who leaves while it is being started: lost_owner_not_active, from the table's guard", async () => {
    const tenant = await shop();
    await admin().query(`
      CREATE FUNCTION test_owner_leaves() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN UPDATE memberships SET revoked_at = now() WHERE tenant_id = NEW.tenant_id AND user_id = NEW.lost_owner_user_id; RETURN NEW; END $$;
      CREATE TRIGGER a_test_owner_leaves BEFORE INSERT ON support_owner_recoveries FOR EACH ROW EXECUTE FUNCTION test_owner_leaves()`);
    try {
      expect(code(await start(tenant).expect(409))).toBe("lost_owner_not_active");
    } finally {
      await admin().query(`DROP TRIGGER a_test_owner_leaves ON support_owner_recoveries; DROP FUNCTION test_owner_leaves()`);
    }
  });
});

describe("owner recovery: without the table or its grants", () => {
  test("paused by revoking INSERT on the invitation marks: nothing new, links refused, stopping still works", async () => {
    const [another, tenant] = [await shop(), await shop({ lost: "owner", partner: "owner", admin: "tenant_admin" })];
    const id = await sentTo(tenant);
    await during(
      `REVOKE INSERT ON support_owner_invitations FROM ${APP_ROLE_NAME}`,
      `GRANT INSERT ON support_owner_invitations TO ${APP_ROLE_NAME}`,
      async () => {
        expect(code(await start(another).expect(503))).toBe("owner_recovery_unavailable");
        expect(code(await complete(tenant, id).expect(503))).toBe("owner_recovery_unavailable");
        expect((await accept()).status).toBe(400);
        expect(await newest(tenant)).toMatchObject({ status: "completed" });
        await inShop("admin", tenant);
        await http().get(SHOP_URL).set("Cookie", cookies.admin).expect(200);
        await cancel(tenant, id).expect(200);
      },
    );
    // Revoked for good: the marks out of reach would otherwise make it an ordinary one.
    await during(
      `REVOKE SELECT ON support_owner_invitations FROM ${APP_ROLE_NAME}`,
      `GRANT SELECT ON support_owner_invitations TO ${APP_ROLE_NAME}`,
      async () => expect((await accept()).status).toBe(400),
    );
    const { rows } = await admin().query(`SELECT status FROM invitations WHERE tenant_id = $1`, [tenant]);
    expect(rows).toEqual([{ status: "revoked" }]);
  });

  test("a suspension ends it although notices cannot be written", async () => {
    const tenant = await shop();
    const id = await sentTo(tenant);
    await during(
      `REVOKE INSERT ON support_access_notices FROM ${APP_ROLE_NAME}`,
      `GRANT INSERT ON support_access_notices TO ${APP_ROLE_NAME}`,
      async () => {
        await http().patch(`/api/v1/tenants/${tenant}`).set("Cookie", cookies.staff).set(SAME_ORIGIN).send({ status: "suspended" }).expect(200);
      },
    );
    expect((await auditOf(id)).at(-1)).toMatchObject({ metadata: { end_reason: "tenant_suspended" } });
  });

  test("503 on both sides; a link already sent is refused; the rest still works", async () => {
    const tenant = await shop();
    await sentTo(tenant);
    await inShop("partner", tenant);
    await admin().query(`UPDATE sessions SET last_seen_at = now(), issued_at = now() WHERE user_id = $1`, [ids.partner]);
    await during(
      `REVOKE SELECT ON support_owner_recoveries FROM ${APP_ROLE_NAME}`,
      `GRANT SELECT ON support_owner_recoveries TO ${APP_ROLE_NAME}`,
      async () => {
        const shopList = (): request.Test => http().get(SHOP_URL).set("Cookie", cookies.partner);
        for (const call of [() => list(tenant), () => start(tenant), () => cancel(tenant, randomUUID()), shopList]) {
          expect(code(await call().expect(503))).toBe("owner_recovery_unavailable");
        }
        expect((await accept()).status).toBe(400);
        const ordinary = await shop();
        await http().patch(`/api/v1/tenants/${ordinary}`).set("Cookie", cookies.staff).set(SAME_ORIGIN).send({ status: "suspended" }).expect(200);
        await http().patch(`/api/v1/tenants/${ordinary}`).set("Cookie", cookies.staff).set(SAME_ORIGIN).send({ status: "active" }).expect(200);
      },
    );
  });
});
