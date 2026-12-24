/**
 * tracked-selling-setting-store-access.http.integration.spec.ts — RTV-10 (successor of RT-1731).
 *
 * Question: can a STORE-LIMITED `owner` or `tenant_admin` (membership
 * `store_access_kind = 'specific'`, granted store S1 only) read the
 * tenant-wide tracked-selling preconditions or flip the tenant-wide switch
 * through `GET` / `PUT /api/inventory/v1/settings/tracked-selling`?
 *
 * The same class of gap RT-1730 closed for the count-sessions setting, and the
 * same answer (REUSE of its store-access pattern):
 *   - platform admin, and owner / tenant_admin with ALL-store access: full body
 *     and the write, unchanged;
 *   - owner / tenant_admin limited to specific stores: `GET` returns the on/off
 *     value only (the store_manager shape, OD-T6) and the preconditions are not
 *     returned; `PUT` is 403 before validation and any write;
 *   - store_manager: on/off only and 403 on `PUT`, unchanged;
 *   - other roles, and a caller with no resolved store authority (a
 *     `dashboard_api` bearer), 403.
 *
 * End to end on real PostgreSQL (all migrations) with the production Auth,
 * Context and Inventory modules and NO guard overridden; the harness is the
 * RT-1730 spec's. The deployment gate POS_TRACKED_SELLING_ENABLED is ON for
 * the whole suite, so its non-disclosing 404 cannot hide the gap.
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
import { InventoryModule } from "../../../src/inventory/inventory.module";
import { SupplierReturnRequestsModule } from "../../../src/purchasing/supplier-return-requests.module";
import { InventoryOpenQuarantineModule } from "../../../src/sales/inventory-open-quarantine.module";
import { PlatformSupportSessionsModule } from "../../../src/platform-support-sessions/platform-support-sessions.module";
import { TRACKED_SELLING_GATE } from "../../../src/inventory/tracked-selling/tracked-selling-gate";
import { PricingSellPathModule } from "../../../src/pricing/pricing-sell-path.module";
import { REDIS_CLIENT } from "../../../src/redis";
import { InventoryStoreDirectoryModule } from "../../../src/stores/inventory-store-directory.module";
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

@Module({ imports: [AuthModule, ContextModule, PlatformSupportSessionsModule, InventoryModule, TransferErpPortModule, InventoryStoreDirectoryModule, InventoryOpenQuarantineModule, SupplierReturnRequestsModule, PricingSellPathModule] })
class TrackedSellingSettingHarness {}

type Uuid = string;
type Cookie = string;

// Fixtures (hex-only UUID suffixes)
const ACME = "17310000-0000-4000-8000-0000000000a1";
const S1 = "17310000-0000-4000-8000-0000000000b1";
const S2 = "17310000-0000-4000-8000-0000000000b2";
const ROLE_OWNER = "17310000-0000-4000-8000-0000000001a1";
const ROLE_TADMIN = "17310000-0000-4000-8000-0000000001a2";
const ROLE_MANAGER = "17310000-0000-4000-8000-0000000001a3";
const ROLE_STAFF = "17310000-0000-4000-8000-0000000001a4";

const OWNER = "17310000-0000-4000-8000-0000000002a1";
const TA_ALL = "17310000-0000-4000-8000-0000000002a2";
/** owner, store_access_kind 'specific', granted S1 only. */
const OWNER_S1 = "17310000-0000-4000-8000-0000000002a3";
/** tenant_admin, store_access_kind 'specific', granted S1 only. */
const TA_S1 = "17310000-0000-4000-8000-0000000002a4";
/** store_manager, store_access_kind 'specific', granted S1 only. */
const MGR_S1 = "17310000-0000-4000-8000-0000000002a5";
/** store_staff, store_access_kind 'specific', granted S1 only. */
const STAFF_S1 = "17310000-0000-4000-8000-0000000002a6";
/** Platform admin, member of no tenant. */
const ADMIN = "17310000-0000-4000-8000-0000000002a7";

const MEM_OWNER_S1 = "17310000-0000-4000-8000-0000000003a3";
const MEM_TA_S1 = "17310000-0000-4000-8000-0000000003a4";
const MEM_MGR_S1 = "17310000-0000-4000-8000-0000000003a5";
const MEM_STAFF_S1 = "17310000-0000-4000-8000-0000000003a6";

const USERS = [OWNER, TA_ALL, OWNER_S1, TA_S1, MGR_S1, STAFF_S1, ADMIN] as const;
const PASSWORD = "Rtv10-Password-ok!";
const OWNER_TOKEN = generateRawToken();
const EMAIL: Record<Uuid, string> = {
  [OWNER]: "owner.rtv10@example.com",
  [TA_ALL]: "ta-all.rtv10@example.com",
  [OWNER_S1]: "owner-s1.rtv10@example.com",
  [TA_S1]: "ta-s1.rtv10@example.com",
  [MGR_S1]: "mgr-s1.rtv10@example.com",
  [STAFF_S1]: "staff-s1.rtv10@example.com",
  [ADMIN]: "admin.rtv10@example.com",
};

const PATH = "/api/inventory/v1/settings/tracked-selling";

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let dockerSkipped = false;
const previousGate = process.env[TRACKED_SELLING_GATE];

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
      [id, EMAIL[id], hash, id === ADMIN],
    );
  }
  await e.admin.query(
    `INSERT INTO tenants (id, slug, name, status) VALUES ($1, 'rtv10-acme', 'Acme', 'active')`,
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
    console.warn(`\n[tracked-selling-setting-store-access.http] Docker NOT AVAILABLE: ${msg}\n`);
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
  const builder = Test.createTestingModule({ imports: [TrackedSellingSettingHarness] });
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
  process.env[TRACKED_SELLING_GATE] = "true";
  dockerSkipped = !(await startDatabase());
  if (!dockerSkipped) app = await bootApp(E());
}, 240_000);

afterAll(async () => {
  if (previousGate === undefined) delete process.env[TRACKED_SELLING_GATE];
  else process.env[TRACKED_SELLING_GATE] = previousGate;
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

async function get(userId: Uuid): Promise<request.Response> {
  const cookie = await signIn(userId);
  return await http().get(PATH).set("Cookie", cookie);
}

async function put(userId: Uuid, body: unknown): Promise<request.Response> {
  const cookie = await signIn(userId);
  return await http().put(PATH).set(SAME_ORIGIN).set("Cookie", cookie).send(body as object);
}

/** Set the stored switch directly (admin pool), with a known last change. */
async function setStored(enabled: boolean): Promise<void> {
  await E().admin.query(
    `INSERT INTO tenant_inventory_settings
       (tenant_id, tracked_selling_enabled, tracked_selling_changed_at, tracked_selling_changed_by, updated_by)
     VALUES ($1, $2, '2026-12-01T00:00:00Z', $3, $3)
     ON CONFLICT (tenant_id) DO UPDATE
       SET tracked_selling_enabled = EXCLUDED.tracked_selling_enabled,
           tracked_selling_changed_at = EXCLUDED.tracked_selling_changed_at,
           tracked_selling_changed_by = EXCLUDED.tracked_selling_changed_by`,
    [ACME, enabled, OWNER],
  );
}

interface StoredSwitch { enabled: boolean; changedBy: string | null }
async function stored(): Promise<StoredSwitch> {
  const r = await E().admin.query<{ tracked_selling_enabled: boolean; tracked_selling_changed_by: string | null }>(
    `SELECT tracked_selling_enabled, tracked_selling_changed_by FROM tenant_inventory_settings WHERE tenant_id = $1`,
    [ACME],
  );
  return { enabled: r.rows[0]!.tracked_selling_enabled, changedBy: r.rows[0]!.tracked_selling_changed_by };
}

async function auditRows(): Promise<number> {
  const r = await E().admin.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM audit_events WHERE tenant_id = $1 AND action = 'inventory.tracked_selling.update'`,
    [ACME],
  );
  return Number(r.rows[0]!.n);
}

interface Setting {
  enabled: boolean;
  changedAt: string | null;
  changedBy: string | null;
  preconditionsMet: boolean | null;
  unmetPreconditions: Array<{ code: string }> | null;
}

/** The on/off-only body a store_manager receives (OD-T6): nothing but `enabled`. */
function onOff(enabled: boolean): Setting {
  return { enabled, changedAt: null, changedBy: null, preconditionsMet: null, unmetPreconditions: null };
}

/** A full body: the last change and the evaluated preconditions. */
function expectFull(res: request.Response, enabled: boolean): void {
  expect(res.status).toBe(200);
  const body = res.body as Setting;
  expect(body.enabled).toBe(enabled);
  expect(body.changedBy).toBe(OWNER);
  expect(body.changedAt).not.toBeNull();
  expect(typeof body.preconditionsMet).toBe("boolean");
  expect(Array.isArray(body.unmetPreconditions)).toBe(true);
}

/** A refused caller gets 403 `forbidden` and no setting fields. */
function expectRefused(res: request.Response, label: string): void {
  const body = res.body as { error?: { code?: string } } & Partial<Setting>;
  expect({ label, status: res.status, code: body.error?.code, enabled: body.enabled, unmet: body.unmetPreconditions }).toEqual({
    label,
    status: 403,
    code: "forbidden",
    enabled: undefined,
    unmet: undefined,
  });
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
});

describe("RTV-10 GET tracked-selling setting — callers that keep their current results (controls)", () => {
  it.each([
    ["owner (all stores)", OWNER],
    ["tenant admin (all stores)", TA_ALL],
    ["platform admin (no membership)", ADMIN],
  ])("%s reads every field, with the preconditions", async (_n, userId) => {
    if (dockerSkipped) return;
    expectFull(await get(userId), false);
  });

  it("store manager (S1 only) reads the on/off value only (OD-T6)", async () => {
    if (dockerSkipped) return;
    await setStored(true);
    const res = await get(MGR_S1);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(onOff(true));
  });

  it("store staff is refused by the role gate with 403", async () => {
    if (dockerSkipped) return;
    expectRefused(await get(STAFF_S1), "store staff");
  });
});

describe("RTV-10 GET tracked-selling setting — store-limited owner / tenant admin read on/off only", () => {
  it.each([
    ["owner (S1 only)", OWNER_S1],
    ["tenant admin (S1 only)", TA_S1],
  ])("%s gets `enabled` only, no preconditions and no last change", async (_n, userId) => {
    if (dockerSkipped) return;
    for (const enabled of [false, true]) {
      await setStored(enabled);
      const res = await get(userId);
      expect(res.status).toBe(200);
      expect(res.body).toEqual(onOff(enabled));
    }
  });

  it("tenant admin (S1 only) with S1 as the active store still reads on/off only", async () => {
    if (dockerSkipped) return;
    await setActive(TA_S1, S1);
    const res = await get(TA_S1);
    await setActive(TA_S1);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(onOff(false));
  });
});

describe("RTV-10 PUT tracked-selling setting — all-store callers keep the write (controls)", () => {
  it.each([
    ["owner (all stores)", OWNER],
    ["tenant admin (all stores)", TA_ALL],
    ["platform admin (no membership)", ADMIN],
  ])("%s switches off: 200, stored and audited", async (_n, userId) => {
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

describe("RTV-10 PUT tracked-selling setting — refused with 403, the stored value unchanged", () => {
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

  it.each(refusedWriters)("%s switching ON: 403 (never the preconditions 409 body), still off", async (label, userId) => {
    if (dockerSkipped) return;
    expectRefused(await put(userId, { enabled: true }), `${label} on`);
    expect(await stored()).toEqual({ enabled: false, changedBy: OWNER });
  });

  it("tenant admin (S1 only) repeating the current value: 403, no preconditions returned", async () => {
    if (dockerSkipped) return;
    expectRefused(await put(TA_S1, { enabled: false }), "repeat");
  });

  it("tenant admin (S1 only) with an invalid body: 403 before validation", async () => {
    if (dockerSkipped) return;
    expectRefused(await put(TA_S1, { enabled: "yes", extra: 1 }), "invalid body");
  });

  it("tenant admin (S1 only) with S1 as the active store: 403, still off", async () => {
    if (dockerSkipped) return;
    await setActive(TA_S1, S1);
    const res = await put(TA_S1, { enabled: false });
    await setActive(TA_S1);
    expectRefused(res, "active store S1");
    expect((await stored()).enabled).toBe(false);
  });
});

describe("RTV-10 tracked-selling setting — no resolved store authority", () => {
  it("a dashboard_api bearer token of the owner is refused on GET with 403 (a token context carries no storeAccess)", async () => {
    if (dockerSkipped) return;
    expectRefused(await http().get(PATH).set("Authorization", `Bearer ${OWNER_TOKEN}`), "bearer GET");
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
