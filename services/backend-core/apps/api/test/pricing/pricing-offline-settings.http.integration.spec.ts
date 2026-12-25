/**
 * RTV-20 — `pricing/pricing-offline-settings.yaml` over HTTP against real Postgres (Testcontainers,
 * every migration, the NOBYPASSRLS `app_test` pool with only the production grants on the settings
 * table) and the real module graph (guards, roles, the shared `IdempotencyInterceptor` over a fake
 * Redis). Only cookie authentication is faked. Every tenant stays on `legacy` pricing.
 *
 * What this proves: roles and scopes with one non-disclosing 404; the order of checks (key, shape,
 * scope, token, rule); the stricter-only rule from both sides, also when both publishes run at once;
 * the set / clear chain; one audit row per publish, in its transaction; replays; tenant isolation;
 * and that each `201` equals the next read. Bodies are validated against the contract.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import type { INestApplication, Provider } from "@nestjs/common";
import { APP_INTERCEPTOR, Reflector } from "@nestjs/core";
import { IdempotencyKeyStore } from "@data-pulse-2/shared";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import request from "supertest";

import { GRANTS } from "../../src/auth/grants/pos-pricing-stream.grants";
import { IDEMPOTENCY_KEY_STORE, IdempotencyInterceptor } from "../../src/idempotency/idempotency.interceptor";
import { INFLIGHT_REDIS, InProgressMarker } from "../../src/idempotency/in-progress-marker";
import { OfflineSettingsModule } from "../../src/pricing/offline-settings/offline-settings.module";
import { lockOfflineSettings } from "../../src/pricing/offline-settings/offline-settings.repository";
import { seedConsoleMember } from "../_helpers/console-members";
import { allContracts, contractDocument } from "../_helpers/openapi-contract";
import { APP_ROLE_NAME, applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import { STORE_A_X, STORE_A_Y, STORE_B_X, TENANT_A, TENANT_B } from "../catalog/__support__/isolation-harness";
import {
  bootScopedApp,
  NON_EXISTENT,
  S_DELETED,
  SES_ADMIN_SPEC,
  SES_OWNER_ALL,
  SES_OWNER_SPEC,
} from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import { DASHBOARD_TOKEN, SES_MANAGER, SES_MANAGER_ACTIVE, SES_PLATFORM, SES_STAFF, seedConsoleSalesFixture } from "../console-sales/__support__/console-sales-fixture";

const CONTRACT = "pricing-offline-settings";
const TABLE = "pricing_offline_policy_revisions";
const b = (tag: string): string => `0b000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const SES_OWNER_B = b("20c1");
const tenantPath = (id: string): string => `/api/v1/tenants/${id}/pricing-offline-settings`;
const storePath = (id: string): string => `/api/v1/stores/${id}/pricing-offline-settings`;

const SYSTEM = { offlineMode: "allow_cached", maxStalenessSeconds: 86400, warnAfterSeconds: 43200, onlineWindowSeconds: 360, pollIntervalSeconds: 300 };
const STRICT = { offlineMode: "deny_if_stale", maxStalenessSeconds: 3600, warnAfterSeconds: 1800, onlineWindowSeconds: 360, pollIntervalSeconds: 300 };
const LOOSE = { ...SYSTEM, maxStalenessSeconds: 172800 };
const SYSTEM_LEVEL = { policySource: "system", policyRevisionId: null, value: SYSTEM };

class FakeRedis {
  private readonly s = new Map<string, string>();
  async get(k: string): Promise<string | null> {
    return this.s.get(k) ?? null;
  }
  async set(k: string, v: string): Promise<unknown> {
    this.s.set(k, v);
    return "OK";
  }
}

let env: PgTestEnv | null = null;
let app: INestApplication;
let seq = 0;

const ajv = addFormats(new Ajv2020({ strict: false, allErrors: true }));
function expectShape(name: string, body: unknown): void {
  const validate = ajv.getSchema(`${CONTRACT}#/components/schemas/${name}`)!;
  validate(body);
  expect([name, validate.errors ?? null]).toEqual([name, null]);
}

beforeAll(async () => {
  ajv.addSchema(contractDocument(allContracts(), CONTRACT) as object, CONTRACT);
  try {
    env = await startPgEnv();
  } catch (err) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") return;
    throw err;
  }
  await applyAllUpAndCreateAppRole(env);
  await seedConsoleSalesFixture(env);
  const privileges = GRANTS.domainRequired.filter(([table]) => table === TABLE).map(([, privilege]) => privilege);
  await env.admin.query(`REVOKE ALL ON ${TABLE} FROM ${APP_ROLE_NAME}; GRANT ${privileges.join(", ")} ON ${TABLE} TO ${APP_ROLE_NAME}`);
  await seedConsoleMember(env.admin, {
    tenantId: TENANT_B, userId: b("20a1"), email: "rtv20-owner-b@example.test", membershipId: b("20b1"), roleId: b("20d1"),
    roleCode: "owner", stores: "all", sessions: { [SES_OWNER_B]: null },
  });
  const redis = new FakeRedis();
  const marker = { trySet: async () => true, del: async () => undefined };
  const store = new IdempotencyKeyStore({
    redis,
    pgWriter: { async insert(): Promise<void> {} },
    pgReader: { async find(): Promise<null> { return null; } },
    defaultTtlMs: 72 * 60 * 60 * 1000,
  });
  const providers: Provider[] = [
    { provide: IDEMPOTENCY_KEY_STORE, useValue: store },
    { provide: INFLIGHT_REDIS, useValue: redis },
    { provide: InProgressMarker, useValue: marker },
    { provide: APP_INTERCEPTOR, useValue: new IdempotencyInterceptor(new Reflector(), store, marker as unknown as InProgressMarker) },
  ];
  app = await bootScopedApp(env, OfflineSettingsModule, undefined, { authLookupPool: env.admin, providers });
  // One listener for the whole file: supertest would otherwise open and close one per request.
  await app.listen(0, "127.0.0.1");
}, 240_000);

afterAll(async () => {
  if (env === null) return;
  await app.close();
  await stopPgEnv(env);
}, 60_000);

beforeEach(async () => {
  if (env === null) return;
  const c = await env.admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(`DELETE FROM ${TABLE}`);
    await c.query(`DELETE FROM audit_events WHERE action = 'pricing.offline_settings.changed'`);
    await c.query("COMMIT");
  } finally {
    c.release();
  }
});

/** A test that needs the database; skipped only under MIGRATION_TEST_ALLOW_SKIP=1. */
function when(name: string, fn: () => Promise<void>): void {
  it(name, async () => {
    if (env === null) return;
    await fn();
  });
}

function newKey(): string {
  seq += 1;
  return ["rtv20", "settings", String(seq).padStart(8, "0")].join("-");
}

function get(path: string, session: string | null = SES_OWNER_ALL): request.Test {
  const req = request(app.getHttpServer()).get(path);
  return session === null ? req : req.set("x-test-session", session);
}

function post(path: string, body: object, session: string | null = SES_OWNER_ALL, key: string | null = newKey()): request.Test {
  const req = request(app.getHttpServer()).post(`${path}/revisions`).set("Origin", "http://127.0.0.1").send(body);
  if (key !== null) void req.set("Idempotency-Key", key);
  return session === null ? req : req.set("x-test-session", session);
}

const settings = (value: object, expectedRevisionId: string | null = null) => ({ expectedRevisionId, value, reason: "Slow branch internet" });
const override = (value: object, expectedRevisionId: string | null = null) => ({ kind: "set", ...settings(value, expectedRevisionId) });
const clear = (expectedRevisionId: string | null) => ({ kind: "clear", expectedRevisionId, reason: "Line repaired" });

function refused(res: request.Response, status: number, code: string): void {
  expect({ status: res.status, code: res.body?.error?.code }).toEqual({ status, code });
}

/** Publishes and returns the new token; the `201` is valid and equals the next read. */
async function published(kind: "tenant" | "store", path: string, body: object, session?: string): Promise<string> {
  const res = await post(path, body, session);
  expect({ status: res.status, error: res.body.error }).toEqual({ status: 201, error: undefined });
  expect(res.headers["cache-control"]).toBe("no-store");
  expectShape(kind === "tenant" ? "TenantPricingOfflineSettings" : "StorePricingOfflineSettings", res.body);
  expect((await get(path)).body).toEqual(res.body);
  return res.body.latestRevisionId as string;
}
const setTenant = (value: object, expected: string | null = null) => published("tenant", tenantPath(TENANT_A), settings(value, expected));
const setStore = (store: string, value: object, expected: string | null = null) => published("store", storePath(store), override(value, expected));

async function counts(): Promise<{ revisions: number; audits: number }> {
  const r = await env!.admin.query(
    `SELECT (SELECT count(*)::int FROM ${TABLE}) AS revisions,
            (SELECT count(*)::int FROM audit_events WHERE action = 'pricing.offline_settings.changed') AS audits`,
  );
  return r.rows[0] as { revisions: number; audits: number };
}

describe("reads", () => {
  when("before anything is set: the system default, no change, no token", async () => {
    const tenant = await get(tenantPath(TENANT_A), SES_ADMIN_SPEC).expect(200);
    expectShape("TenantPricingOfflineSettings", tenant.body);
    expect(tenant.body).toEqual({ tenantLevel: SYSTEM_LEVEL, latestChange: null, latestRevisionId: null });
    const store = await get(storePath(STORE_A_X.toUpperCase()), SES_MANAGER).expect(200);
    expectShape("StorePricingOfflineSettings", store.body);
    expect(store.body).toEqual({ storeId: STORE_A_X, effective: SYSTEM_LEVEL, tenantLevel: SYSTEM_LEVEL, latestChange: null, latestRevisionId: null });
  });

  when("one 404 for a role, a tenant or a Store the caller may not read; 400 for a bad shape; 401 for a bearer", async () => {
    const notFound: [string, string][] = [
      [tenantPath(TENANT_A), SES_MANAGER], [tenantPath(TENANT_A), SES_STAFF], [tenantPath(TENANT_B), SES_OWNER_ALL],
      [storePath(STORE_A_X), SES_STAFF], [storePath(STORE_A_X), SES_MANAGER_ACTIVE], [storePath(STORE_A_Y), SES_ADMIN_SPEC],
      [storePath(STORE_B_X), SES_OWNER_ALL], [storePath(S_DELETED), SES_OWNER_SPEC], [storePath(NON_EXISTENT), SES_OWNER_ALL],
    ];
    for (const [path, session] of notFound) {
      const res = await get(path, session);
      expect([path, session, res.status]).toEqual([path, session, 404]);
      expect(res.body.error).toMatchObject({ code: "not_found", message: "Not Found" });
    }
    for (const path of [tenantPath("nope"), storePath("nope"), `${tenantPath(TENANT_A)}?at=now`, `${storePath(STORE_A_X)}?at=now`]) {
      refused(await get(path), 400, "validation_error");
    }
    await get(tenantPath(TENANT_A), null).set("Authorization", `Bearer ${DASHBOARD_TOKEN}`).expect(401);
  });
});

describe("publishes", () => {
  when("tenant: two revisions, each with its audit row; Stores without an override follow", async () => {
    const first = await setTenant(STRICT);
    const second = await setTenant(LOOSE, first);
    const store = await get(storePath(STORE_A_X)).expect(200);
    expect(store.body).toMatchObject({ effective: { policySource: "tenant", policyRevisionId: second, value: LOOSE }, latestRevisionId: null });
    const rows = await env!.admin.query(
      `SELECT a.tenant_id::text AS tenant, a.store_id, a.target_id::text AS target, a.metadata, r.created_by_user_id = a.actor_user_id AS same_actor
         FROM audit_events a JOIN ${TABLE} r ON r.id = a.target_id ORDER BY r.created_at`,
    );
    const audit = (id: string, old: object, next: object) => ({
      tenant: TENANT_A, store_id: null, target: id, same_actor: true,
      metadata: { scope: "tenant", kind: "set", revision_id: id, old_value: old, new_value: next, reason: "Slow branch internet" },
    });
    expect(rows.rows).toEqual([audit(first, SYSTEM, STRICT), audit(second, STRICT, LOOSE)]);
  });

  when("Store: set, replace, clear, set again; the audit names the Store and the override before", async () => {
    const first = await setStore(STORE_A_X, STRICT);
    const second = await setStore(STORE_A_X, SYSTEM, first);
    const cleared = await published("store", storePath(STORE_A_X), clear(second));
    expect((await get(storePath(STORE_A_X))).body).toMatchObject({ effective: SYSTEM_LEVEL, latestChange: { kind: "clear" }, latestRevisionId: cleared });
    refused(await post(storePath(STORE_A_X), clear(cleared)), 422, "override_not_active");
    await setStore(STORE_A_X, STRICT, cleared);
    const rows = await env!.admin.query(
      `SELECT a.store_id::text AS store, metadata->>'kind' AS kind, metadata->'old_value' AS old, metadata->'new_value' AS next
         FROM audit_events a JOIN ${TABLE} r ON r.id = a.target_id ORDER BY r.created_at`,
    );
    const at = (kind: string, old: object | null, next: object | null) => ({ store: STORE_A_X, kind, old, next });
    expect(rows.rows).toEqual([at("set", null, STRICT), at("set", STRICT, SYSTEM), at("clear", SYSTEM, null), at("set", null, STRICT)]);
    // The other Store of the tenant is untouched.
    expect((await get(storePath(STORE_A_Y))).body).toMatchObject({ effective: SYSTEM_LEVEL, latestRevisionId: null });
  });

  when("a clear before any override is 422; a stale token is 409 even when the value also breaks the rule", async () => {
    refused(await post(storePath(STORE_A_X), clear(null)), 422, "override_not_active");
    const store = await setStore(STORE_A_X, STRICT);
    refused(await post(storePath(STORE_A_X), override(LOOSE)), 409, "pricing_offline_settings_changed_concurrently");
    refused(await post(storePath(STORE_A_X), clear(NON_EXISTENT)), 409, "pricing_offline_settings_changed_concurrently");
    refused(await post(tenantPath(TENANT_A), settings({ ...STRICT, offlineMode: "online_only" }, store)), 409, "pricing_offline_settings_changed_concurrently");
    expect(await counts()).toEqual({ revisions: 1, audits: 1 });
  });

  when("roles and scopes: a refused publish writes nothing", async () => {
    const cases: [string, object, string][] = [
      [tenantPath(TENANT_A), settings(STRICT), SES_MANAGER], [tenantPath(TENANT_A), settings(STRICT), SES_STAFF],
      [tenantPath(TENANT_B), settings(STRICT), SES_OWNER_ALL], [storePath(STORE_A_X), override(STRICT), SES_ADMIN_SPEC],
      // RTV-113: a company-wide publish needs access to every store.
      [tenantPath(TENANT_A), settings(STRICT), SES_ADMIN_SPEC], [tenantPath(TENANT_A), settings(STRICT), SES_OWNER_SPEC],
      [storePath(STORE_A_X), override(STRICT), SES_MANAGER], [storePath(STORE_A_Y), override(STRICT), SES_OWNER_SPEC],
      [storePath(S_DELETED), override(STRICT), SES_OWNER_SPEC], [storePath(STORE_B_X), override(STRICT), SES_OWNER_ALL],
    ];
    for (const [path, body, session] of cases) {
      const res = await post(path, body, session);
      expect([path, session, res.status]).toEqual([path, session, 404]);
    }
    await post(tenantPath(TENANT_A), settings(STRICT), null).set("Authorization", `Bearer ${DASHBOARD_TOKEN}`).expect(401);
    // The session stand-in skips the real guard, so the Origin check is proven with a cookie.
    const noOrigin = await request(app.getHttpServer()).post(`${tenantPath(TENANT_A)}/revisions`)
      .set("Cookie", "dp2_session=not-a-session").set("Idempotency-Key", newKey()).send(settings(STRICT));
    refused(noOrigin, 403, "origin_rejected");
    expect(await counts()).toEqual({ revisions: 0, audits: 0 });
    // And the callers who may: an all-store owner at tenant level, an owner limited to this Store, a platform admin's session.
    const token = await published("tenant", tenantPath(TENANT_A), settings(SYSTEM), SES_OWNER_ALL);
    await published("tenant", tenantPath(TENANT_A), settings(LOOSE, token), SES_PLATFORM);
    await published("store", storePath(STORE_A_X), override(STRICT), SES_OWNER_SPEC);
  });

  when("shape: the key first, then the path and body, before any scope check", async () => {
    refused(await post(tenantPath("nope"), {}, SES_OWNER_ALL, null), 400, "idempotency_key_required");
    refused(await post(tenantPath(TENANT_B), settings({ ...STRICT, warnAfterSeconds: 3601 })), 400, "validation_error");
    refused(await post(storePath(NON_EXISTENT), { ...override(STRICT), storeId: STORE_A_X }), 400, "validation_error");
    refused(await post(storePath("nope"), override(STRICT)), 400, "validation_error");
    const query = await request(app.getHttpServer()).post(`${tenantPath(TENANT_A)}/revisions?dry_run=1`)
      .set("Origin", "http://127.0.0.1").set("x-test-session", SES_OWNER_ALL).set("Idempotency-Key", newKey()).send(settings(STRICT));
    refused(query, 400, "validation_error");
    expect(await counts()).toEqual({ revisions: 0, audits: 0 });
  });
});

describe("a Store may only be stricter", () => {
  when("a looser override is refused against the default and against a set tenant level; equal is accepted", async () => {
    refused(await post(storePath(STORE_A_X), override(LOOSE)), 422, "override_looser_than_tenant");
    await setTenant(STRICT);
    refused(await post(storePath(STORE_A_X), override(SYSTEM)), 422, "override_looser_than_tenant");
    await setStore(STORE_A_X, STRICT);
  });

  when("a tenant change that leaves overrides looser names every such Store: deactivated and out of scope too, deleted and cleared not", async () => {
    const tenant = await setTenant(SYSTEM);
    const x = await setStore(STORE_A_X, SYSTEM);
    const y = await setStore(STORE_A_Y, SYSTEM);
    await env!.admin.query(`UPDATE stores SET deleted_at = NULL WHERE id = $1`, [S_DELETED]);
    await setStore(S_DELETED, SYSTEM);
    await env!.admin.query(`UPDATE stores SET deleted_at = now() WHERE id = $1`, [S_DELETED]);
    await env!.admin.query(`UPDATE stores SET is_active = false WHERE id = $1`, [STORE_A_Y]);
    try {
      // RTV-113: a store-limited caller is refused before the check that names other Stores.
      expect((await post(tenantPath(TENANT_A), settings(STRICT, tenant), SES_ADMIN_SPEC)).body.error.details).toBeUndefined();
      const res = await post(tenantPath(TENANT_A), settings(STRICT, tenant), SES_OWNER_ALL);
      refused(res, 422, "store_overrides_looser_than_tenant");
      expectShape("StoreOverridesLooserError", res.body);
      expect([...res.body.error.details.storeIds].sort()).toEqual([STORE_A_X, STORE_A_Y].sort());
      await setStore(STORE_A_X, STRICT, x);
      await published("store", storePath(STORE_A_Y), clear(y));
      await setTenant(STRICT, tenant);
    } finally {
      await env!.admin.query(`UPDATE stores SET is_active = true WHERE id = $1`, [STORE_A_Y]);
    }
  });

  when("an online_only override wider than a deny_if_stale tenant's staleness blocks the tenant change", async () => {
    await setStore(STORE_A_X, { offlineMode: "online_only", maxStalenessSeconds: 200, warnAfterSeconds: 100, onlineWindowSeconds: 360, pollIntervalSeconds: 300 });
    const denyAt = (maxStalenessSeconds: number) => settings({ ...STRICT, maxStalenessSeconds, warnAfterSeconds: 100 });
    refused(await post(tenantPath(TENANT_A), denyAt(359)), 422, "store_overrides_looser_than_tenant");
    await published("tenant", tenantPath(TENANT_A), denyAt(360));
  });
});

describe("concurrency", () => {
  /** Holds the tenant's settings lock until both requests wait for it, then lets them go. */
  async function together(first: request.Test, second: request.Test): Promise<request.Response[]> {
    const holder = await env!.admin.connect();
    try {
      await holder.query("BEGIN");
      await lockOfflineSettings(holder, TENANT_A);
      const both = Promise.all([first, second].map((r) => r.then((res) => res)));
      for (let n = 0; ; n += 1) {
        const r = await env!.admin.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`);
        if (r.rows[0].n === 2) break;
        if (n === 200) throw new Error("the two publishes do not wait for one lock");
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await holder.query("COMMIT");
      return await both;
    } finally {
      holder.release();
    }
  }

  when("a tenant tightening and a Store override that is looser than it: one of the two wins", async () => {
    const results = await together(post(tenantPath(TENANT_A), settings(STRICT)), post(storePath(STORE_A_X), override(SYSTEM)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(await counts()).toEqual({ revisions: 1, audits: 1 });
  });

  when("two publishes with one token: one 201, one 409", async () => {
    const results = await together(post(tenantPath(TENANT_A), settings(STRICT)), post(tenantPath(TENANT_A), settings(LOOSE)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await counts()).toEqual({ revisions: 1, audits: 1 });
  });
});

describe("retries and isolation", () => {
  when("a same-key retry replays the 201, also after the Store is deleted; another body is 409", async () => {
    const key = newKey();
    const first = await post(storePath(STORE_A_X), override(STRICT), SES_OWNER_ALL, key).expect(201);
    await env!.admin.query(`UPDATE stores SET deleted_at = now() WHERE id = $1`, [STORE_A_X]);
    try {
      const again = await post(storePath(STORE_A_X), override(STRICT), SES_OWNER_ALL, key).expect(201);
      expect(again.headers["idempotent-replayed"]).toBe("true");
      expect(again.body).toEqual(first.body);
      refused(await post(storePath(STORE_A_X), override(SYSTEM), SES_OWNER_ALL, key), 409, "idempotency_key_conflict");
    } finally {
      await env!.admin.query(`UPDATE stores SET deleted_at = NULL WHERE id = $1`, [STORE_A_X]);
    }
    expect(await counts()).toEqual({ revisions: 1, audits: 1 });
  });

  when("after a lost replay record, a new key with the same token cannot publish twice", async () => {
    await setTenant(STRICT);
    refused(await post(tenantPath(TENANT_A), settings(STRICT)), 409, "pricing_offline_settings_changed_concurrently");
  });

  when("the revision rolls back when its audit row cannot be written", async () => {
    await env!.admin.query(
      `CREATE FUNCTION test_refuse_settings_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
       CREATE TRIGGER test_refuse_settings_audit BEFORE INSERT ON audit_events FOR EACH ROW
         WHEN (NEW.action = 'pricing.offline_settings.changed') EXECUTE FUNCTION test_refuse_settings_audit()`,
    );
    try {
      refused(await post(tenantPath(TENANT_A), settings(STRICT)), 500, "internal_error");
    } finally {
      await env!.admin.query(`DROP TRIGGER test_refuse_settings_audit ON audit_events; DROP FUNCTION test_refuse_settings_audit()`);
    }
    expect(await counts()).toEqual({ revisions: 0, audits: 0 });
  });

  when("a revision dated before its predecessor (the database clock went back) is the server's 500, not a 400", async () => {
    const id = b("20e1");
    await env!.admin.query(
      `ALTER TABLE ${TABLE} DISABLE TRIGGER USER;
       INSERT INTO ${TABLE} (id, tenant_id, scope, kind, offline_mode, max_staleness_seconds, warn_after_seconds, online_window_seconds,
                             poll_interval_seconds, reason, created_by_user_id, correlation_id, created_at)
         SELECT '${id}', '${TENANT_A}', 'tenant', 'set', 'allow_cached', 86400, 43200, 360, 300, 'future', u.id, u.id, now() + interval '1 hour'
           FROM users u LIMIT 1;
       ALTER TABLE ${TABLE} ENABLE TRIGGER USER`,
    );
    refused(await post(tenantPath(TENANT_A), settings(STRICT, id)), 500, "internal_error");
  });

  when("tenant B's settings are its own", async () => {
    await setTenant(STRICT);
    expect((await get(tenantPath(TENANT_B), SES_OWNER_B).expect(200)).body).toMatchObject({ tenantLevel: SYSTEM_LEVEL, latestRevisionId: null });
    await post(tenantPath(TENANT_B), settings(LOOSE), SES_OWNER_B).expect(201);
    expect((await get(tenantPath(TENANT_A))).body.tenantLevel.value).toEqual(STRICT);
  });
});
