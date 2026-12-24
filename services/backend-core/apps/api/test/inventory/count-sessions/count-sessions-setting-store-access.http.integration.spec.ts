/**
 * count-sessions-setting-store-access.http.integration.spec.ts — RT-1730.
 *
 * Question: can a STORE-LIMITED `owner` or `tenant_admin` (membership
 * `store_access_kind = 'specific'`, granted store S1 only) read the
 * organization-wide count-activation readiness (blockers of every store) or
 * flip the tenant-wide activation switch through
 * `GET` / `PUT /api/inventory/v1/settings/count-sessions`?
 *
 * End to end on real PostgreSQL (all migrations) with the production Auth,
 * Context and Inventory modules and NO guard overridden: the domain pool
 * (PG_POOL) is the NOBYPASSRLS `app_test` role, the pre-tenant lookup pool is
 * the admin pool. Only Redis, email and the async audit enqueuer are
 * substituted, and the store directory is wrapped (same lookups) so the spec
 * can see whether the readiness evaluation ran. The harness is the RT-1720
 * audit spec's.
 *
 * Owner decision 2026-12-06 (RT-1724, revised D4):
 *   - platform admin, and owner / tenant_admin with ALL-store access: full
 *     body and the write, unchanged (409s unchanged);
 *   - owner / tenant_admin limited to specific stores: `GET` returns the
 *     on/off value only (the store_manager shape), and the readiness is not
 *     evaluated; `PUT` is 403 before validation, readiness and any write;
 *   - store_manager: on/off only and 403 on `PUT`, unchanged;
 *   - other roles, and a caller with no resolved store authority (a
 *     `dashboard_api` bearer), 403.
 *
 * The seeded tenant has two stores and no warehouse mapping and no Connector,
 * so the readiness is unmet with per-store blockers on S1 and S2.
 *
 * NOTE: CI runs Testcontainers (db-integration; never sets
 * MIGRATION_TEST_ALLOW_SKIP). Locally without Docker this suite skips when
 * MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { generateRawToken, hashPassword, hashToken } from "@data-pulse-2/auth";
import { createLogger } from "@data-pulse-2/shared";
import { type INestApplication, Module } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import request from "supertest";

import { AUDIT_JOB_ENQUEUER, NoOpAuditJobEnqueuer } from "../../../src/audit/audit-job.enqueuer";
import { AuthModule } from "../../../src/auth/auth.module";
import { TransferErpPortModule } from "../../../src/erp-sync/erpnext-posting/transfer-erp-port.module";
import { GlobalExceptionFilter } from "../../../src/common/exception.filter";
import { LoggingInterceptor } from "../../../src/common/logging.interceptor";
import type { RedisLike } from "../../../src/common/rate-limit/rate-limit";
import { RequestIdInterceptor } from "../../../src/common/request-id.interceptor";
import { ZodValidationPipe } from "../../../src/common/zod-validation.pipe";
import { ContextModule } from "../../../src/context/context.module";
import { AUTH_LOOKUP_POOL, PG_POOL } from "../../../src/database";
import { EMAIL_JOB_ENQUEUER, NoOpEmailJobEnqueuer } from "../../../src/email/email-job.enqueuer";
import { INVENTORY_STORE_DIRECTORY, type InventoryStoreDirectory } from "../../../src/inventory";
import { InventoryModule } from "../../../src/inventory/inventory.module";
import { SupplierReturnRequestsModule } from "../../../src/purchasing/supplier-return-requests.module";
import { InventoryOpenQuarantineModule } from "../../../src/sales/inventory-open-quarantine.module";
import { PlatformSupportSessionsModule } from "../../../src/platform-support-sessions/platform-support-sessions.module";
import { PricingSellPathModule } from "../../../src/pricing/pricing-sell-path.module";
import { REDIS_CLIENT } from "../../../src/redis";
import { InventoryStoreDirectoryModule } from "../../../src/stores/inventory-store-directory.module";
import { liveAndNamedStores, lockStoreZone, stockHoldingStoreIds, stockHoldingStoreProfiles } from "../../../src/stores/store-lookups";
import {
  applyAllUpAndCreateAppRole,
  startPgEnv,
  stopPgEnv,
  type PgTestEnv,
} from "../../_helpers/postgres-container";
import { SAME_ORIGIN } from "../../_helpers/same-origin";

class AlwaysAllowRedis implements RedisLike {
  async incrWindow(): Promise<{ count: number; ttlMs: number }> { return { count: 1, ttlMs: -1 }; }
  async pttl(): Promise<number> { return -1; }
  async decr(): Promise<number> { return 0; }
  async del(): Promise<number> { return 0; }
}

/** The production store lookups, counting how often the readiness evaluation asked for the stores. */
const readinessLookups = { count: 0 };
const countingDirectory: InventoryStoreDirectory = {
  liveAndNamedStores,
  lockStoreZone,
  stockHoldingStoreIds,
  stockHoldingStoreProfiles: (client, tenantId, storeIds) => {
    readinessLookups.count += 1;
    return stockHoldingStoreProfiles(client, tenantId, storeIds);
  },
};

@Module({ imports: [AuthModule, ContextModule, PlatformSupportSessionsModule, InventoryModule, TransferErpPortModule, InventoryStoreDirectoryModule, InventoryOpenQuarantineModule, SupplierReturnRequestsModule, PricingSellPathModule] })
class CountSessionsSettingHarness {}

type Uuid = string;
type Cookie = string;

// Fixtures (hex-only UUID suffixes)
const ACME = "17300000-0000-4000-8000-0000000000a1";
const S1 = "17300000-0000-4000-8000-0000000000b1";
const S2 = "17300000-0000-4000-8000-0000000000b2";
const ROLE_OWNER = "17300000-0000-4000-8000-0000000001a1";
const ROLE_TADMIN = "17300000-0000-4000-8000-0000000001a2";
const ROLE_MANAGER = "17300000-0000-4000-8000-0000000001a3";
const ROLE_STAFF = "17300000-0000-4000-8000-0000000001a4";

const OWNER = "17300000-0000-4000-8000-0000000002a1";
const TA_ALL = "17300000-0000-4000-8000-0000000002a2";
/** owner, store_access_kind 'specific', granted S1 only. */
const OWNER_S1 = "17300000-0000-4000-8000-0000000002a3";
/** tenant_admin, store_access_kind 'specific', granted S1 only. */
const TA_S1 = "17300000-0000-4000-8000-0000000002a4";
/** store_manager, store_access_kind 'specific', granted S1 only. */
const MGR_S1 = "17300000-0000-4000-8000-0000000002a5";
/** store_staff, store_access_kind 'specific', granted S1 only. */
const STAFF_S1 = "17300000-0000-4000-8000-0000000002a6";
/** Platform admin, member of no tenant. */
const ADMIN = "17300000-0000-4000-8000-0000000002a7";
/** Platform admin who also owns this tenant. */
const ADMIN_OWNER = "17300000-0000-4000-8000-0000000002a8";

const MEM_OWNER_S1 = "17300000-0000-4000-8000-0000000003a3";
const MEM_TA_S1 = "17300000-0000-4000-8000-0000000003a4";
const MEM_MGR_S1 = "17300000-0000-4000-8000-0000000003a5";
const MEM_STAFF_S1 = "17300000-0000-4000-8000-0000000003a6";

const OPEN_SESSION = "17300000-0000-4000-8000-0000000004a1";

const USERS = [OWNER, TA_ALL, OWNER_S1, TA_S1, MGR_S1, STAFF_S1, ADMIN, ADMIN_OWNER] as const;
const PASSWORD = "Rt1730-Password-ok!";
const OWNER_TOKEN = generateRawToken();
const EMAIL: Record<Uuid, string> = {
  [OWNER]: "owner.rt1730@example.com",
  [TA_ALL]: "ta-all.rt1730@example.com",
  [OWNER_S1]: "owner-s1.rt1730@example.com",
  [TA_S1]: "ta-s1.rt1730@example.com",
  [MGR_S1]: "mgr-s1.rt1730@example.com",
  [STAFF_S1]: "staff-s1.rt1730@example.com",
  [ADMIN]: "admin.rt1730@example.com",
  [ADMIN_OWNER]: "admin-owner.rt1730@example.com",
};

const PATH = "/api/inventory/v1/settings/count-sessions";
const SELF_APPROVAL = "/api/inventory/v1/settings/count-self-approval";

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
  for (const id of USERS) {
    await e.admin.query(
      `INSERT INTO users (id, email, password_hash, is_platform_admin) VALUES ($1, $2, $3, $4)`,
      [id, EMAIL[id], hash, id === ADMIN || id === ADMIN_OWNER],
    );
  }
  await e.admin.query(
    `INSERT INTO tenants (id, slug, name, status) VALUES ($1, 'rt1730-acme', 'Acme', 'active')`,
    [ACME],
  );
  await e.admin.query(
    `INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $3, 'S1', 'Store 1'), ($2, $3, 'S2', 'Store 2')`,
    [S1, S2, ACME],
  );
  await e.admin.query(
    `INSERT INTO roles (id, tenant_id, code, name) VALUES
       ($1, $5, 'owner', 'Owner'), ($2, $5, 'tenant_admin', 'Tenant admin'),
       ($3, $5, 'store_manager', 'Manager'), ($4, $5, 'store_staff', 'Staff')`,
    [ROLE_OWNER, ROLE_TADMIN, ROLE_MANAGER, ROLE_STAFF, ACME],
  );
  await e.admin.query(
    `INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind) VALUES
       (gen_random_uuid(), $1, $2, $3, 'all'),
       (gen_random_uuid(), $1, $4, $5, 'all'),
       (gen_random_uuid(), $1, $16, $3, 'all'),
       ($6, $1, $7, $3, 'specific'),
       ($8, $1, $9, $5, 'specific'),
       ($10, $1, $11, $12, 'specific'),
       ($13, $1, $14, $15, 'specific')`,
    [
      ACME,
      OWNER, ROLE_OWNER,
      TA_ALL, ROLE_TADMIN,
      MEM_OWNER_S1, OWNER_S1,
      MEM_TA_S1, TA_S1,
      MEM_MGR_S1, MGR_S1, ROLE_MANAGER,
      MEM_STAFF_S1, STAFF_S1, ROLE_STAFF,
      ADMIN_OWNER,
    ],
  );
  for (const membershipId of [MEM_OWNER_S1, MEM_TA_S1, MEM_MGR_S1, MEM_STAFF_S1]) {
    await e.admin.query(
      `INSERT INTO store_access (membership_id, store_id, tenant_id) VALUES ($1, $2, $3)`,
      [membershipId, S1, ACME],
    );
  }
  await e.admin.query(
    `INSERT INTO auth_tokens (id, token_hash, tenant_id, user_id, scope, expires_at)
     VALUES (gen_random_uuid(), $1, $2, $3, 'dashboard_api', now() + interval '1 day')`,
    [hashToken(OWNER_TOKEN), ACME, OWNER],
  );
}

async function startDatabase(): Promise<boolean> {
  try {
    env = await startPgEnv();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] !== "1") throw new Error(`Container start failed: ${msg}`);
    // eslint-disable-next-line no-console
    console.warn(`\n[count-sessions-setting-store-access.http] Docker NOT AVAILABLE: ${msg}\n`);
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
    [INVENTORY_STORE_DIRECTORY, countingDirectory],
  ];
  const builder = Test.createTestingModule({ imports: [CountSessionsSettingHarness] });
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

async function get(userId: Uuid, path = PATH): Promise<request.Response> {
  const cookie = await signIn(userId);
  return await http().get(path).set("Cookie", cookie);
}

async function put(userId: Uuid, body: unknown, path = PATH): Promise<request.Response> {
  const cookie = await signIn(userId);
  return await http().put(path).set(SAME_ORIGIN).set("Cookie", cookie).send(body as object);
}

/** Set the stored switch directly (admin pool), with a known last change. */
async function setStored(enabled: boolean): Promise<void> {
  await E().admin.query(
    `INSERT INTO tenant_inventory_settings
       (tenant_id, count_sessions_enabled, count_sessions_changed_at, count_sessions_changed_by, updated_by)
     VALUES ($1, $2, '2026-12-01T00:00:00Z', $3, $3)
     ON CONFLICT (tenant_id) DO UPDATE
       SET count_sessions_enabled = EXCLUDED.count_sessions_enabled,
           count_sessions_changed_at = EXCLUDED.count_sessions_changed_at,
           count_sessions_changed_by = EXCLUDED.count_sessions_changed_by`,
    [ACME, enabled, OWNER],
  );
}

interface StoredSwitch { enabled: boolean; changedBy: string | null }
async function stored(): Promise<StoredSwitch> {
  const r = await E().admin.query<{ count_sessions_enabled: boolean; count_sessions_changed_by: string | null }>(
    `SELECT count_sessions_enabled, count_sessions_changed_by FROM tenant_inventory_settings WHERE tenant_id = $1`,
    [ACME],
  );
  return { enabled: r.rows[0]!.count_sessions_enabled, changedBy: r.rows[0]!.count_sessions_changed_by };
}

async function auditRows(): Promise<number> {
  const r = await E().admin.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM audit_events WHERE tenant_id = $1 AND action = 'inventory.count_sessions.update'`,
    [ACME],
  );
  return Number(r.rows[0]!.n);
}

interface Setting {
  enabled: boolean;
  changedAt: string | null;
  changedBy: string | null;
  readinessMet: boolean | null;
  unmetReadiness: Array<{ code: string; storeId: string | null }> | null;
}

/** The on/off-only body a store_manager receives: nothing but `enabled`. */
function onOff(enabled: boolean): Setting {
  return { enabled, changedAt: null, changedBy: null, readinessMet: null, unmetReadiness: null };
}

/** A full body: the readiness is evaluated and lists blockers of BOTH stores. */
function expectFull(res: request.Response, enabled: boolean): void {
  expect(res.status).toBe(200);
  const body = res.body as Setting;
  expect(body.enabled).toBe(enabled);
  expect(body.changedBy).toBe(OWNER);
  expect(body.readinessMet).toBe(false);
  const stores = new Set((body.unmetReadiness ?? []).map((u) => u.storeId));
  expect(stores.has(S1)).toBe(true);
  expect(stores.has(S2)).toBe(true);
}

/** A refused caller gets 403 `forbidden` and no setting fields. */
function expectRefused(res: request.Response, label: string): void {
  const body = res.body as { error?: { code?: string } } & Partial<Setting>;
  expect({ label, status: res.status, code: body.error?.code, enabled: body.enabled, unmet: body.unmetReadiness }).toEqual({
    label,
    status: 403,
    code: "forbidden",
    enabled: undefined,
    unmet: undefined,
  });
  expect(JSON.stringify(res.body)).not.toContain(S2);
}

beforeAll(async () => {
  if (dockerSkipped) return;
  for (const u of USERS) {
    await signIn(u);
    await setActive(u);
  }
});

beforeEach(async () => {
  if (dockerSkipped) return;
  await setStored(false);
  readinessLookups.count = 0;
});

describe("RT-1730 GET count-sessions setting — callers that keep their current results (controls)", () => {
  it.each([
    ["owner (all stores)", OWNER],
    ["tenant admin (all stores)", TA_ALL],
    ["platform admin (no membership)", ADMIN],
  ])("%s reads every field, with the blockers of every store", async (_n, userId) => {
    if (dockerSkipped) return;
    expectFull(await get(userId), false);
    expect(readinessLookups.count).toBe(1);
  });

  it("store manager (S1 only) reads the on/off value only", async () => {
    if (dockerSkipped) return;
    await setStored(true);
    const res = await get(MGR_S1);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(onOff(true));
    expect(readinessLookups.count).toBe(0);
  });

  it("store staff is refused by the role gate with 403", async () => {
    if (dockerSkipped) return;
    expectRefused(await get(STAFF_S1), "store staff");
  });
});

describe("RT-1730 GET count-sessions setting — store-limited owner / tenant admin read on/off only", () => {
  it.each([
    ["owner (S1 only)", OWNER_S1],
    ["tenant admin (S1 only)", TA_S1],
  ])("%s gets `enabled` only, no readiness, no store detail, and the readiness is not evaluated", async (_n, userId) => {
    if (dockerSkipped) return;
    for (const enabled of [false, true]) {
      await setStored(enabled);
      readinessLookups.count = 0;
      const res = await get(userId);
      expect(res.status).toBe(200);
      expect(res.body).toEqual(onOff(enabled));
      expect(JSON.stringify(res.body)).not.toContain(S1);
      expect(JSON.stringify(res.body)).not.toContain(S2);
      expect(readinessLookups.count).toBe(0);
    }
  });

  it("tenant admin (S1 only) with S1 as the active store still reads on/off only", async () => {
    if (dockerSkipped) return;
    await setActive(TA_S1, S1);
    const res = await get(TA_S1);
    await setActive(TA_S1);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(onOff(false));
    expect(readinessLookups.count).toBe(0);
  });
});

describe("RT-1730 PUT count-sessions setting — all-store callers keep the write and its 409s (controls)", () => {
  it.each([
    ["owner (all stores)", OWNER],
    ["tenant admin (all stores)", TA_ALL],
    ["platform admin (no membership)", ADMIN],
  ])("%s switching on is refused with 409 count_sessions_readiness_unmet while readiness is unmet", async (_n, userId) => {
    if (dockerSkipped) return;
    const res = await put(userId, { enabled: true });
    expect(res.status).toBe(409);
    expect((res.body as { error?: { code?: string } }).error?.code).toBe("count_sessions_readiness_unmet");
    expect((await stored()).enabled).toBe(false);
  });

  it("owner (all stores) switching off while a session is open is refused with 409 count_sessions_open", async () => {
    if (dockerSkipped) return;
    await setStored(true);
    await E().admin.query(
      `INSERT INTO count_sessions (id, tenant_id, store_id, scope_product_ids, opened_by)
       VALUES ($1, $2, $3, ARRAY[gen_random_uuid()], $4)`,
      [OPEN_SESSION, ACME, S2, OWNER],
    );
    try {
      const res = await put(OWNER, { enabled: false });
      expect(res.status).toBe(409);
      expect((res.body as { error?: { code?: string } }).error?.code).toBe("count_sessions_open");
      expect((await stored()).enabled).toBe(true);
    } finally {
      await E().admin.query(`DELETE FROM count_sessions WHERE id = $1`, [OPEN_SESSION]);
    }
  });

  it.each([
    ["tenant admin (all stores)", TA_ALL],
    ["platform admin (no membership)", ADMIN],
  ])("%s switches off (no open session): 200, stored and audited", async (_n, userId) => {
    if (dockerSkipped) return;
    await setStored(true);
    const before = await auditRows();
    const res = await put(userId, { enabled: false });
    expect(res.status).toBe(200);
    expect((res.body as Setting).enabled).toBe(false);
    expect(await stored()).toEqual({ enabled: false, changedBy: userId });
    expect(await auditRows()).toBe(before + 1);
  });
});

describe("RT-1730 PUT count-sessions setting — refused with 403, the stored value unchanged", () => {
  const refusedWriters: ReadonlyArray<readonly [string, Uuid]> = [
    ["owner (S1 only)", OWNER_S1],
    ["tenant admin (S1 only)", TA_S1],
    ["store manager (S1 only)", MGR_S1],
    ["store staff (S1 only)", STAFF_S1],
  ];

  it.each(refusedWriters)("%s switching OFF a switched-on tenant: 403, still on, no audit", async (label, userId) => {
    if (dockerSkipped) return;
    await setStored(true);
    const before = await auditRows();
    expectRefused(await put(userId, { enabled: false }), `${label} off`);
    expect(await stored()).toEqual({ enabled: true, changedBy: OWNER });
    expect(await auditRows()).toBe(before);
  });

  it.each(refusedWriters)("%s switching ON: 403 (never the readiness 409 body), still off, readiness not evaluated", async (label, userId) => {
    if (dockerSkipped) return;
    expectRefused(await put(userId, { enabled: true }), `${label} on`);
    expect(await stored()).toEqual({ enabled: false, changedBy: OWNER });
    expect(readinessLookups.count).toBe(0);
  });

  it("tenant admin (S1 only) repeating the current value: 403, no readiness returned", async () => {
    if (dockerSkipped) return;
    expectRefused(await put(TA_S1, { enabled: false }), "repeat");
    expect(readinessLookups.count).toBe(0);
  });

  it("tenant admin (S1 only) with an invalid body: 403 before validation", async () => {
    if (dockerSkipped) return;
    expectRefused(await put(TA_S1, { enabled: "yes", extra: 1 }), "invalid body");
  });

  it("tenant admin (S1 only) with S1 as the active store: 403, still off", async () => {
    if (dockerSkipped) return;
    await setActive(TA_S1, S1);
    const res = await put(TA_S1, { enabled: true });
    await setActive(TA_S1);
    expectRefused(res, "active store S1");
    expect((await stored()).enabled).toBe(false);
  });
});

describe("RT-1730 count-sessions setting — no resolved store authority", () => {
  it("a dashboard_api bearer token of the owner is refused on GET with 403 (a token context carries no storeAccess)", async () => {
    if (dockerSkipped) return;
    expectRefused(await http().get(PATH).set("Authorization", `Bearer ${OWNER_TOKEN}`), "bearer GET");
    expect(readinessLookups.count).toBe(0);
  });

  it("a dashboard_api bearer token of the owner is refused on PUT with 403, still on", async () => {
    if (dockerSkipped) return;
    await setStored(true);
    expectRefused(
      await http().put(PATH).set("Authorization", `Bearer ${OWNER_TOKEN}`).send({ enabled: false }),
      "bearer PUT",
    );
    expect((await stored()).enabled).toBe(true);
  });
});

describe("RTV-47 count-self-approval — only the merchant's own owner changes it", () => {
  const codeOf = (res: request.Response) => (res.body as { error?: { code?: string } }).error?.code;

  it.each([
    ["the owner", OWNER],
    ["a platform admin who owns this tenant", ADMIN_OWNER],
  ])("%s switches it on and off", async (_n, userId) => {
    if (dockerSkipped) return;
    const on = await put(userId, { enabled: true, reason: "one person" }, SELF_APPROVAL);
    expect([on.status, on.body]).toEqual([200, expect.objectContaining({ enabled: true, reason: "one person", changedBy: userId })]);
    expect((await put(userId, { enabled: false }, SELF_APPROVAL)).body).toMatchObject({ enabled: false, changedBy: userId });
  });

  it("a platform admin with no membership sees who switched it on, and cannot change it", async () => {
    if (dockerSkipped) return;
    await put(OWNER, { enabled: true, reason: "one person" }, SELF_APPROVAL);
    for (const body of [{ enabled: false }, { enabled: true, reason: "support" }]) {
      const res = await put(ADMIN, body, SELF_APPROVAL);
      expect([res.status, codeOf(res)]).toEqual([403, "count_self_approval_owner_only"]);
    }
    const read = await get(ADMIN, SELF_APPROVAL);
    expect([read.status, read.body]).toEqual([200, expect.objectContaining({ enabled: true, reason: "one person", changedBy: OWNER })]);
  });

  it("a tenant admin neither reads nor changes it", async () => {
    if (dockerSkipped) return;
    for (const res of [await get(TA_ALL, SELF_APPROVAL), await put(TA_ALL, { enabled: false }, SELF_APPROVAL)]) {
      expect([res.status, codeOf(res)]).toEqual([403, "count_self_approval_owner_only"]);
    }
  });
});
