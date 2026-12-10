/**
 * Jira RT-1767 (PERF-BE-02a) — `idempotency_keys` store predicate the unique index can use.
 *
 * The four mirror statements matched `store_id IS NOT DISTINCT FROM $n`, which a btree never takes
 * as an index condition, so each probe filtered `store_id` after the index lookup. They now use
 * `storeIdMatches` (`store_id IS NULL` or `store_id = $n`). Against the REAL mirror on the
 * NOBYPASSRLS app role:
 *
 *   SP-1  claim / find / complete / release behave the same for a null and a non-null store id,
 *         and the (tenant, store, client, key) scopes stay distinct (null vs store X vs store Y);
 *   SP-2  a fenced release (claimExpiresAt) drops only the caller's own claim in a store scope;
 *   SP-3  with ~6,000 rows in the tenant, EXPLAIN of the find statement shows store_id in the
 *         Index Cond of idempotency_keys_scope_uidx for both branches (printed with the old
 *         predicate's plan between `RT-1767 PERF EVIDENCE` markers).
 *
 * Docker policy: hard failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { IdempotencyMirrorConflict } from "@data-pulse-2/shared";
import { runWithTenantContext } from "@data-pulse-2/db/middleware/tenant-context";
import { Pool } from "pg";

import { PgIdempotencyMirror, storeIdMatches } from "../../src/idempotency/pg-mirror";
import { startPgEnvOrSkip } from "../_helpers/device-module-app";
import { stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import { STORE_A_X, STORE_A_Y, TENANT_A, seedCatalogIsolationFixture } from "../catalog/__support__/isolation-harness";

const CLIENT = "rt1767-client";
const HOUR_MS = 60 * 60 * 1000;
const FP = Buffer.from("rt1767-fingerprint");
const SEEDED = 6_000;

let env: PgTestEnv | null = null;
let admin: Pool;
let app: Pool;
let mirror: PgIdempotencyMirror;

const skipped = (): boolean => env === null;
const later = (ms: number): Date => new Date(Date.now() + ms);

beforeAll(async () => {
  env = await startPgEnvOrSkip("RT-1767 idempotency store predicate");
  if (env === null) return;
  admin = new Pool({ connectionString: env.adminUri });
  await seedCatalogIsolationFixture(env);
  app = env.app as unknown as Pool;
  mirror = new PgIdempotencyMirror(app);
}, 600_000);

afterAll(async () => {
  if (admin) await admin.end().catch(() => undefined);
  if (env) await stopPgEnv(env);
}, 60_000);

describe("RT-1767 storeIdMatches", () => {
  it("chooses an index-usable branch by value and keeps the parameter referenced", () => {
    expect(storeIdMatches(4, null)).toBe("store_id IS NULL AND $4::uuid IS NULL");
    expect(storeIdMatches(8, STORE_A_X)).toBe("store_id = $8::uuid");
    expect(storeIdMatches(4, null)).not.toMatch(/DISTINCT/);
  });
});

describe.each([
  ["a null store id", null],
  ["a store id", STORE_A_X],
] as const)("SP-1 the mirror with %s", (_label, storeId) => {
  const key = `rt1767-sp1-${storeId === null ? "null" : "store"}`;
  const scope = { tenantId: TENANT_A, storeId, clientId: CLIENT, key };

  it("claims, refuses a second claim, completes, replays and keeps the scopes apart", async () => {
    if (skipped()) return;
    await mirror.claim({ ...scope, fingerprint: FP, expiresAt: later(HOUR_MS) });
    expect((await mirror.find(scope))?.result.status).toBe(0);
    await expect(mirror.claim({ ...scope, fingerprint: FP, expiresAt: later(HOUR_MS) })).rejects.toBeInstanceOf(
      IdempotencyMirrorConflict,
    );

    // The same client and key in the other scopes are distinct rows.
    const others = [null, STORE_A_X, STORE_A_Y].filter((s) => s !== storeId);
    for (const other of others) expect(await mirror.find({ ...scope, storeId: other })).toBeNull();

    await mirror.insert({ ...scope, fingerprint: FP, expiresAt: later(HOUR_MS), result: { status: 201, body: { ok: storeId } } });
    const done = await mirror.find(scope);
    expect(done?.result).toEqual({ status: 201, body: { ok: storeId } });
    // A same-body completion again is a no-op (the SELECT branch); a different body conflicts.
    await mirror.insert({ ...scope, fingerprint: FP, expiresAt: later(HOUR_MS), result: { status: 201, body: { ok: storeId } } });
    await expect(
      mirror.insert({ ...scope, fingerprint: Buffer.from("other"), expiresAt: later(HOUR_MS), result: { status: 201, body: null } }),
    ).rejects.toThrow("idempotency completion conflict");

    // release drops only a claim (response_status 0), never a completed result.
    await mirror.release(scope);
    expect((await mirror.find(scope))?.result.status).toBe(201);
    for (const other of others) expect(await mirror.find({ ...scope, storeId: other })).toBeNull();
  });
});

describe("SP-2 fenced release in a store scope", () => {
  it("drops only the caller's own claim", async () => {
    if (skipped()) return;
    const scope = { tenantId: TENANT_A, storeId: STORE_A_Y, clientId: CLIENT, key: "rt1767-sp2" };
    const expiresAt = later(HOUR_MS);
    await mirror.claim({ ...scope, fingerprint: FP, expiresAt });
    await mirror.release({ ...scope, claimExpiresAt: new Date(expiresAt.getTime() + 1000) });
    expect((await mirror.find(scope))?.result.status).toBe(0);
    await mirror.release({ ...scope, claimExpiresAt: expiresAt });
    expect(await mirror.find(scope)).toBeNull();
  });
});

describe("SP-3 the find statement uses store_id as an index condition", () => {
  const findSql = (predicate: string): string =>
    `EXPLAIN SELECT request_hash, response_status, response_body, expires_at
       FROM idempotency_keys
      WHERE tenant_id = $1 AND client_id = $2 AND key = $3 AND ${predicate}
      LIMIT 1`;

  async function plan(predicate: string, storeId: string | null): Promise<string> {
    return await runWithTenantContext(app, { tenantId: TENANT_A, isPlatformAdmin: false }, async (client) => {
      const r = await client.query<{ "QUERY PLAN": string }>(findSql(predicate), [TENANT_A, CLIENT, "rt1767-probe", storeId]);
      return r.rows.map((row) => row["QUERY PLAN"]).join("\n");
    });
  }

  it("for a null and a non-null store id, and prints the evidence", async () => {
    if (skipped()) return;
    await admin.query(
      `INSERT INTO idempotency_keys (id, tenant_id, store_id, client_id, key, request_hash, response_status, response_body, expires_at)
       SELECT gen_random_uuid(), $1::uuid,
              CASE g % 3 WHEN 0 THEN NULL WHEN 1 THEN $2::uuid ELSE $3::uuid END,
              $4, 'rt1767-seed-' || g, '\\x00'::bytea, 201, '{}'::jsonb, now() + interval '1 day'
         FROM generate_series(1, $5::int) g`,
      [TENANT_A, STORE_A_X, STORE_A_Y, CLIENT, SEEDED],
    );
    await admin.query("ANALYZE idempotency_keys");

    const plans = {
      store: await plan(storeIdMatches(4, STORE_A_X), STORE_A_X),
      nullStore: await plan(storeIdMatches(4, null), null),
      before: await plan("store_id IS NOT DISTINCT FROM $4", STORE_A_X),
    };
    console.log(
      [
        "=== RT-1767 PERF EVIDENCE ===",
        `idempotency_keys rows in tenant=${SEEDED} node=${process.version}`,
        "--- find, store_id = $4 (after)",
        plans.store,
        "--- find, store_id IS NULL (after)",
        plans.nullStore,
        "--- find, store_id IS NOT DISTINCT FROM $4 (before)",
        plans.before,
        "=== END RT-1767 PERF EVIDENCE ===",
      ].join(String.fromCharCode(10)),
    );

    expect(plans.store).toMatch(/idempotency_keys_scope_uidx/);
    expect(plans.store).toMatch(/Index Cond: .*store_id = /);
    expect(plans.nullStore).toMatch(/idempotency_keys_scope_uidx/);
    expect(plans.nullStore).toMatch(/Index Cond: .*store_id IS NULL/);
  }, 120_000);
});
