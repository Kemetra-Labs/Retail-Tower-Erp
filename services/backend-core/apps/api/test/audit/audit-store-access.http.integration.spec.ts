/**
 * audit-store-access.http.integration.spec.ts — RT-1720 verification.
 *
 * Question: can a STORE-LIMITED `tenant_admin` (membership
 * `store_access_kind = 'specific'`, granted store S1 only) read audit events
 * of another store (S2) of the same tenant through
 * `GET /api/v1/audit/events`?
 *
 * End to end on real PostgreSQL (all migrations) with the production
 * modules and NO guard overridden: the domain pool (PG_POOL) is the
 * NOBYPASSRLS `app_test` role, the pre-tenant lookup pool is the admin pool.
 * Only Redis, email and the async audit enqueuer are substituted (the same
 * harness as `platform-audit.http.integration.spec.ts`).
 *
 * Role contexts: owner (all stores), tenant admin (all stores), tenant admin
 * (S1 only), store manager (S1 only), platform admin (no membership).
 *
 * Verified 2026-12-06 on main 504fc8d: before the fix the store-limited
 * tenant admin received S2's rows with no filter, with `store_id=S2`, with
 * `action=shift.force_closed`, with S1 as the active store and across a
 * cursor walk. Owner decision 2026-12-06 (option a): such a caller is refused
 * with 403 `forbidden` (`AuditStoreAccessGuard`) whatever the filter or
 * cursor, and so is a caller with no resolved store authority (a
 * `dashboard_api` bearer).
 *
 * NOTE: CI runs Testcontainers (db-integration; never sets
 * MIGRATION_TEST_ALLOW_SKIP). Locally without Docker this suite skips when
 * MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { generateRawToken, hashPassword, hashToken } from "@data-pulse-2/auth";
import { createLogger } from "@data-pulse-2/shared";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import request from "supertest";

import { AuditModule } from "../../src/audit/audit.module";
import { AUDIT_JOB_ENQUEUER, NoOpAuditJobEnqueuer } from "../../src/audit/audit-job.enqueuer";
import { AuthModule } from "../../src/auth/auth.module";
import { REDIS_CLIENT } from "../../src/redis";
import { AUTH_LOOKUP_POOL, PG_POOL } from "../../src/database";
import { EMAIL_JOB_ENQUEUER, NoOpEmailJobEnqueuer } from "../../src/email/email-job.enqueuer";
import type { RedisLike } from "../../src/common/rate-limit/rate-limit";
import { GlobalExceptionFilter } from "../../src/common/exception.filter";
import { LoggingInterceptor } from "../../src/common/logging.interceptor";
import { RequestIdInterceptor } from "../../src/common/request-id.interceptor";
import { ZodValidationPipe } from "../../src/common/zod-validation.pipe";
import { ContextModule } from "../../src/context/context.module";
import { PlatformSupportSessionsModule } from "../../src/platform-support-sessions/platform-support-sessions.module";
import {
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

type Uuid = string;
type Cookie = string;
type Query = Record<string, string>;

// Fixtures (hex-only UUID suffixes)
const ACME = "17200000-0000-4000-8000-0000000000a1";
const S1 = "17200000-0000-4000-8000-0000000000b1";
const S2 = "17200000-0000-4000-8000-0000000000b2";
const ROLE_OWNER = "17200000-0000-4000-8000-0000000001a1";
const ROLE_TADMIN = "17200000-0000-4000-8000-0000000001a2";
const ROLE_MANAGER = "17200000-0000-4000-8000-0000000001a3";

const OWNER = "17200000-0000-4000-8000-0000000002a1";
const TA_ALL = "17200000-0000-4000-8000-0000000002a2";
/** tenant_admin, store_access_kind 'specific', granted S1 only. */
const TA_S1 = "17200000-0000-4000-8000-0000000002a3";
/** store_manager, store_access_kind 'specific', granted S1 only. */
const MGR_S1 = "17200000-0000-4000-8000-0000000002a4";
/** Platform admin, member of no tenant. */
const ADMIN = "17200000-0000-4000-8000-0000000002a5";

const MEM_TA_S1 = "17200000-0000-4000-8000-0000000003a3";
const MEM_MGR_S1 = "17200000-0000-4000-8000-0000000003a4";

const PASSWORD = "Rt1720-Password-ok!";
const OWNER_TOKEN = generateRawToken();
const EMAIL: Record<Uuid, string> = {
  [OWNER]: "owner.rt1720@example.com",
  [TA_ALL]: "ta-all.rt1720@example.com",
  [TA_S1]: "ta-s1.rt1720@example.com",
  [MGR_S1]: "mgr-s1.rt1720@example.com",
  [ADMIN]: "admin.rt1720@example.com",
};

const PATH = "/api/v1/audit/events";

// Audit rows, newest first. Store S1, store S2 (two, so a cursor walk with
// limit 1 crosses them), and one tenant-level row (store_id NULL).
const EV_S1 = "17200000-0000-4000-8000-0000000004a1";
const EV_S2_A = "17200000-0000-4000-8000-0000000004a2";
const EV_S2_B = "17200000-0000-4000-8000-0000000004a3";
const EV_TENANT = "17200000-0000-4000-8000-0000000004a4";
const SEEDED = [EV_S1, EV_S2_A, EV_S2_B, EV_TENANT];

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let dockerSkipped = false;

function E(): PgTestEnv {
  if (!env) throw new Error("env not initialized");
  return env;
}
function http(): ReturnType<typeof request> {
  if (!app) throw new Error("app not initialized");
  return request(app.getHttpServer());
}

async function seed(e: PgTestEnv): Promise<void> {
  const hash = await hashPassword(PASSWORD);
  for (const id of [OWNER, TA_ALL, TA_S1, MGR_S1, ADMIN]) {
    await e.admin.query(
      `INSERT INTO users (id, email, password_hash, is_platform_admin) VALUES ($1, $2, $3, $4)`,
      [id, EMAIL[id], hash, id === ADMIN],
    );
  }
  await e.admin.query(
    `INSERT INTO tenants (id, slug, name, status) VALUES ($1, 'rt1720-acme', 'Acme', 'active')`,
    [ACME],
  );
  await e.admin.query(
    `INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $3, 'S1', 'Store 1'), ($2, $3, 'S2', 'Store 2')`,
    [S1, S2, ACME],
  );
  await e.admin.query(
    `INSERT INTO roles (id, tenant_id, code, name) VALUES
       ($1, $4, 'owner', 'Owner'), ($2, $4, 'tenant_admin', 'Tenant admin'), ($3, $4, 'store_manager', 'Manager')`,
    [ROLE_OWNER, ROLE_TADMIN, ROLE_MANAGER, ACME],
  );
  await e.admin.query(
    `INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind) VALUES
       (gen_random_uuid(), $1, $2, $6, 'all'),
       (gen_random_uuid(), $1, $3, $7, 'all'),
       ($9, $1, $4, $7, 'specific'),
       ($10, $1, $5, $8, 'specific')`,
    [ACME, OWNER, TA_ALL, TA_S1, MGR_S1, ROLE_OWNER, ROLE_TADMIN, ROLE_MANAGER, MEM_TA_S1, MEM_MGR_S1],
  );
  await e.admin.query(
    `INSERT INTO store_access (membership_id, store_id, tenant_id) VALUES ($1, $3, $4), ($2, $3, $4)`,
    [MEM_TA_S1, MEM_MGR_S1, S1, ACME],
  );
  await e.admin.query(
    `INSERT INTO auth_tokens (id, token_hash, tenant_id, user_id, scope, expires_at)
     VALUES (gen_random_uuid(), $1, $2, $3, 'dashboard_api', now() + interval '1 day')`,
    [hashToken(OWNER_TOKEN), ACME, OWNER],
  );
  const row = (id: Uuid, at: string, store: Uuid | null, action: string): Promise<unknown> =>
    e.admin.query(
      `INSERT INTO audit_events (id, occurred_at, tenant_id, store_id, actor_user_id, action, target_type, metadata)
       VALUES ($1, $2::timestamptz, $3, $4, $5, $6, 'shift', '{}'::jsonb)`,
      [id, at, ACME, store, OWNER, action],
    );
  await row(EV_S1, "2026-12-05T12:00:04Z", S1, "shift.force_closed");
  await row(EV_S2_A, "2026-12-05T12:00:03Z", S2, "shift.force_closed");
  await row(EV_S2_B, "2026-12-05T12:00:02Z", S2, "shift.force_closed");
  await row(EV_TENANT, "2026-12-05T12:00:01Z", null, "tenant.settings_updated");
}

async function startDatabase(): Promise<boolean> {
  try {
    env = await startPgEnv();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] !== "1") throw new Error(`Container start failed: ${msg}`);
    // eslint-disable-next-line no-console
    console.warn(`\n[audit-store-access.http] Docker NOT AVAILABLE: ${msg}\n`);
    return false;
  }
  await applyAllUpAndCreateAppRole(env);
  await seed(env);
  return true;
}

async function bootApp(e: PgTestEnv): Promise<INestApplication> {
  const overrides: ReadonlyArray<readonly [unknown, unknown]> = [
    [PG_POOL, e.app],
    [AUTH_LOOKUP_POOL, e.admin],
    [REDIS_CLIENT, new AlwaysAllowRedis()],
    [EMAIL_JOB_ENQUEUER, new NoOpEmailJobEnqueuer()],
    [AUDIT_JOB_ENQUEUER, new NoOpAuditJobEnqueuer()],
  ];
  const builder = Test.createTestingModule({
    imports: [AuthModule, ContextModule, AuditModule, PlatformSupportSessionsModule],
  });
  for (const [token, value] of overrides) builder.overrideProvider(token).useValue(value);
  const nest = (await builder.compile()).createNestApplication({ bufferLogs: true, logger: false });
  nest.use(cookieParser());
  nest.useGlobalInterceptors(
    new RequestIdInterceptor(),
    new LoggingInterceptor(createLogger({ service: "api-test", level: "silent" })),
  );
  nest.useGlobalFilters(new GlobalExceptionFilter());
  nest.useGlobalPipes(new ZodValidationPipe());
  await nest.init();
  return nest;
}

beforeAll(async () => {
  dockerSkipped = !(await startDatabase());
  if (!dockerSkipped) app = await bootApp(E());
}, 240_000);

afterAll(async () => {
  if (app) await app.close().catch(() => undefined);
  if (env) await stopPgEnv(env);
}, 60_000);

// Helpers
const cookies = new Map<Uuid, Cookie>();
async function signIn(userId: Uuid): Promise<Cookie> {
  const cached = cookies.get(userId);
  if (cached) return cached;
  const res = await http()
    .post("/api/v1/auth/signin")
    .set(SAME_ORIGIN)
    .send({ email: EMAIL[userId], password: PASSWORD })
    .expect(200);
  const cookie = [res.headers["set-cookie"] ?? []].flat().find((c: string) => c.startsWith("dp2_session="))!.split(";")[0]!;
  cookies.set(userId, cookie);
  return cookie;
}

/** Point the caller's live session at ACME (and optionally an active store). */
async function setActive(userId: Uuid, storeId: Uuid | null = null): Promise<void> {
  await E().admin.query(
    `UPDATE sessions SET active_tenant_id = $1, active_store_id = $2
      WHERE user_id = $3 AND revoked_at IS NULL`,
    [ACME, storeId, userId],
  );
}

async function get(userId: Uuid, query: Query = {}): Promise<request.Response> {
  const cookie = await signIn(userId);
  return await http().get(PATH).query(query).set("Cookie", cookie);
}

interface Item { id: string; store_id: string | null; tenant_id: string | null }
interface Page { items: Item[]; next_cursor: string | null }

/** The seeded ids a 200 page holds (the platform admin's own cross-tenant rows are ignored). */
function seededIds(res: request.Response): string[] {
  return (res.body as Page).items.map((i) => i.id).filter((id) => SEEDED.includes(id));
}

/** A refused caller gets 403 `forbidden` and no rows. */
function expectRefused(res: request.Response, label: string): void {
  const code = (res.body as { error?: { code?: string } }).error?.code;
  const items = (res.body as Partial<Page>).items;
  expect({ label, status: res.status, code, items }).toEqual({ label, status: 403, code: "forbidden", items: undefined });
}

beforeAll(async () => {
  if (dockerSkipped) return;
  for (const u of [OWNER, TA_ALL, TA_S1, MGR_S1, ADMIN]) {
    await signIn(u);
    await setActive(u);
  }
});

describe("RT-1720 audit read — callers that keep their current results (controls)", () => {
  it.each([
    ["owner (all stores)", OWNER],
    ["tenant admin (all stores)", TA_ALL],
    ["platform admin (no membership)", ADMIN],
  ])("%s gets 200 with every store's rows and the tenant-level row", async (_n, userId) => {
    if (dockerSkipped) return;
    const res = await get(userId, { limit: "200" });
    expect(res.status).toBe(200);
    expect(seededIds(res)).toEqual(SEEDED);
  });

  it("store manager (S1 only) is refused by the role gate with 403", async () => {
    if (dockerSkipped) return;
    const res = await get(MGR_S1);
    expect(res.status).toBe(403);
  });

  it("store-limited tenant admin cannot set S2 as the active store (control: the guard checks the ACTIVE store only)", async () => {
    if (dockerSkipped) return;
    await setActive(TA_S1, S2);
    const res = await get(TA_S1);
    await setActive(TA_S1);
    expect(res.status).toBe(404);
  });
});

describe("RT-1720 audit read — store-limited tenant admin (S1 only) is refused with 403", () => {
  it("no filter, no active store", async () => {
    if (dockerSkipped) return;
    expectRefused(await get(TA_S1, { limit: "200" }), "no filter");
  });

  it("explicit store_id = S2", async () => {
    if (dockerSkipped) return;
    expectRefused(await get(TA_S1, { store_id: S2, limit: "200" }), "store_id=S2");
  });

  it("explicit store_id = S1 (inside its own access)", async () => {
    if (dockerSkipped) return;
    expectRefused(await get(TA_S1, { store_id: S1 }), "store_id=S1");
  });

  it("action = shift.force_closed (the Today force-closed read)", async () => {
    if (dockerSkipped) return;
    expectRefused(await get(TA_S1, { action: "shift.force_closed", limit: "200" }), "action=shift.force_closed");
  });

  it("active store S1 in the session", async () => {
    if (dockerSkipped) return;
    await setActive(TA_S1, S1);
    const res = await get(TA_S1, { limit: "200" });
    await setActive(TA_S1);
    expectRefused(res, "active store S1");
  });

  it("a cursor issued to an all-store caller", async () => {
    if (dockerSkipped) return;
    const first = await get(OWNER, { limit: "1" });
    expect(first.status).toBe(200);
    const cursor = (first.body as Page).next_cursor;
    expect(cursor).not.toBeNull();
    expectRefused(await get(TA_S1, { limit: "1", cursor: cursor! }), "cursor");
  });

  it("an invalid query (refused before validation)", async () => {
    if (dockerSkipped) return;
    expectRefused(await get(TA_S1, { limit: "0" }), "limit=0");
  });
});

describe("RT-1720 audit read — no resolved store authority", () => {
  it("a dashboard_api bearer token of the owner is refused with 403 (a token context carries no storeAccess)", async () => {
    if (dockerSkipped) return;
    expectRefused(await http().get(PATH).set("Authorization", `Bearer ${OWNER_TOKEN}`), "dashboard_api bearer");
  });
});
