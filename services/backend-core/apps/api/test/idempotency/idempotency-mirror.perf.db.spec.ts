/**
 * Jira RT-1768 (performance audit 2026-12-09, PERF-BE-02; Wave 0 "measure first") — the idempotency
 * mirror's find and complete statements (src/idempotency/pg-mirror.ts) on about 1,000,000 rows.
 *
 * The audit graded PERF-BE-02 B: `idempotency_keys` is probed with `store_id IS NOT DISTINCT FROM $n`,
 * which the unique index (tenant_id, store_id, client_id, key) NULLS NOT DISTINCT can only use by its
 * leading tenant column, but no plan on realistic data existed. This spec records the plans. It adds
 * no index and asserts no timing, and it asserts no plan shape either: RT-1767 changes this predicate
 * in parallel, and the spec measures whatever predicate `pg-mirror.ts` sends on the commit it runs on.
 *
 * What it does:
 *   1. Starts its own Postgres (isolated: one million rows must not load the shared server the other
 *      spec files clone from), migrates it and seeds 1,000,000 completed keys: 800,000 for the probed
 *      tenant over 20 stores, 50,000 of its keys with no store, and 50,000 for each of three other
 *      tenants. 250 devices (client ids). `VACUUM ANALYZE`, the steady state autovacuum reaches.
 *   2. Calls the real `PgIdempotencyMirror` on the NOBYPASSRLS `app_test` role and prints
 *      `EXPLAIN (ANALYZE, BUFFERS)` of, captured on the client and transaction of the real call:
 *        - find: a hit with a store, a hit with no store, and a miss;
 *        - complete (the claim UPDATE in insert()): with a store and with no store, explained inside a
 *          rolled-back savepoint before the real UPDATE, so the plan shows the claim row it completes.
 *   3. Times 200 warm finds of each kind through the real mirror.
 *
 * The evidence is printed between `RT-1768 IDEMPOTENCY EVIDENCE` markers before any assertion.
 * Assertions: the seed counts, the mirror's answers, and that the role does not bypass RLS.
 *
 * Docker policy: hard failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { performance } from "node:perf_hooks";

import type { Pool } from "pg";

import {
  explainCapture,
  timingSummary,
  type ExplainCapture,
} from "../../../../packages/db/__tests__/_helpers/explain-capture";
import { PgIdempotencyMirror } from "../../src/idempotency/pg-mirror";
import {
  applyAllUpAndCreateAppRole,
  startPgEnv,
  stopPgEnv,
  type PgTestEnv,
} from "../_helpers/postgres-container";

const TENANT = "0a000000-0000-7000-8000-000017680001";
const OTHER_TENANTS = [
  "0a000000-0000-7000-8000-000017680002",
  "0a000000-0000-7000-8000-000017680003",
  "0a000000-0000-7000-8000-000017680004",
] as const;
const STORE_BASE = 0x176800001000;
const STORES = 20;
const DEVICES = 250;
const STORE_ROWS = 800_000;
const NULL_STORE_ROWS = 50_000;
const OTHER_TENANT_ROWS = 50_000;
const TOTAL = STORE_ROWS + NULL_STORE_ROWS + OTHER_TENANTS.length * OTHER_TENANT_ROWS;
const TIMED_CALLS = 200;

let env: PgTestEnv | null = null;
let capture: ExplainCapture;
let mirror: PgIdempotencyMirror;
const evidence: string[] = [];

const skipped = (): boolean => env === null;
const storeOf = (g: number): string => `0a000000-0000-7000-8000-${(STORE_BASE + (g % STORES)).toString(16).padStart(12, "0")}`;
const clientOf = (g: number): string => `device-${g % DEVICES}`;
const hash = (s: string): Buffer => Buffer.from(s.padEnd(32, "#").slice(0, 32));

/**
 * By table and verb, not exact text, so the spec follows RT-1767's predicate change: find is the
 * mirror's only SELECT that reads response_body with LIMIT 1, complete its only UPDATE. The claim
 * upsert, the release DELETE and insert()'s fallback SELECT request_hash stay unmatched.
 */
const label = (sql: string): string | null => {
  if (/^\s*SELECT[\s\S]*response_body[\s\S]*FROM idempotency_keys[\s\S]*LIMIT 1/.test(sql)) return "FIND";
  if (/^\s*UPDATE idempotency_keys/.test(sql)) return "COMPLETE";
  return null;
};

async function seed(admin: Pool): Promise<void> {
  const storeSql = `('0a000000-0000-7000-8000-' || lpad(to_hex(${STORE_BASE}::bigint + (g % ${STORES})), 12, '0'))::uuid`;
  const columns = `(id, tenant_id, store_id, client_id, key, request_hash, response_status, response_body, created_at, expires_at)`;
  // Completed keys over the last day; a tenth already expired (awaiting the sweep), the rest live.
  const rest = `decode(md5(g::text), 'hex'), 201, '{"ok":true}'::jsonb, now() - (g % 1440) * interval '1 minute',
                now() + CASE WHEN g % 10 = 0 THEN interval '-1 hour' ELSE interval '23 hours' END`;
  await admin.query(
    `INSERT INTO idempotency_keys ${columns}
     SELECT gen_random_uuid(), $1::uuid, ${storeSql}, 'device-' || (g % ${DEVICES}), 'idem-s-' || g, ${rest}
       FROM generate_series(1, ${STORE_ROWS}) g`,
    [TENANT],
  );
  await admin.query(
    `INSERT INTO idempotency_keys ${columns}
     SELECT gen_random_uuid(), $1::uuid, NULL, 'device-' || (g % ${DEVICES}), 'idem-n-' || g, ${rest}
       FROM generate_series(1, ${NULL_STORE_ROWS}) g`,
    [TENANT],
  );
  for (const tenant of OTHER_TENANTS) {
    await admin.query(
      `INSERT INTO idempotency_keys ${columns}
       SELECT gen_random_uuid(), $1::uuid, ${storeSql}, 'device-' || (g % ${DEVICES}), 'idem-o-' || g, ${rest}
         FROM generate_series(1, ${OTHER_TENANT_ROWS}) g`,
      [tenant],
    );
  }
  await admin.query(`VACUUM ANALYZE idempotency_keys`);
}

beforeAll(async () => {
  try {
    env = await startPgEnv({ isolated: true });
  } catch (err: unknown) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] !== "1") throw err;
    // eslint-disable-next-line no-console
    console.warn(`\n[RT-1768 idempotency EXPLAIN] Docker NOT AVAILABLE — skipping: ${String(err)}\n`);
    return;
  }
  await applyAllUpAndCreateAppRole(env);
  await env.admin.query(
    `INSERT INTO tenants (id, name, slug) SELECT t, 'RT-1768 ' || t, 'rt1768-' || right(t::text, 4) FROM unnest($1::uuid[]) t`,
    [[TENANT, ...OTHER_TENANTS]],
  );
  const t0 = performance.now();
  await seed(env.admin);
  evidence.push(`seed_ms=${(performance.now() - t0).toFixed(0)} node=${process.version}`);
  capture = explainCapture(env.app as unknown as Pool, label);
  mirror = new PgIdempotencyMirror(capture.pool);
}, 900_000);

afterAll(async () => {
  if (evidence.length > 0) {
    // eslint-disable-next-line no-console
    console.log(["=== RT-1768 IDEMPOTENCY EVIDENCE ===", ...evidence, "=== END RT-1768 IDEMPOTENCY EVIDENCE ==="].join("\n"));
  }
  if (env) await stopPgEnv(env);
}, 120_000);

/** Runs `call` with the capture armed and returns the one plan it captured. */
async function explained(what: string, call: () => Promise<unknown>): Promise<string> {
  const before = capture.plans.length;
  capture.arm();
  try {
    await call();
  } finally {
    capture.disarm();
  }
  const mine = capture.plans.slice(before);
  for (const p of mine) {
    evidence.push(`--- EXPLAIN (ANALYZE, BUFFERS) ${p.label}: ${what} (role=${p.role} bypassrls=${p.bypassRls})`, p.plan);
  }
  expect(mine).toHaveLength(1);
  expect(mine[0]!.bypassRls).toBe(false);
  expect(mine[0]!.plan).toContain("idempotency_keys");
  return mine[0]!.plan;
}

describe(`RT-1768 — idempotency mirror at ${TOTAL} rows`, () => {
  const G = 400_017;
  const storeHit = { tenantId: TENANT, storeId: storeOf(G), clientId: clientOf(G), key: `idem-s-${G}` };
  const nullHit = { tenantId: TENANT, storeId: null, clientId: clientOf(G % NULL_STORE_ROWS), key: `idem-n-${G % NULL_STORE_ROWS}` };
  const miss = { tenantId: TENANT, storeId: storeOf(G), clientId: clientOf(G), key: "idem-s-absent" };

  it("seeds the intended volume", async () => {
    if (skipped()) return;
    const r = await env!.admin.query<Record<string, number>>(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE tenant_id = $1)::int AS probed_tenant,
              count(*) FILTER (WHERE tenant_id = $1 AND store_id IS NULL)::int AS probed_tenant_no_store,
              pg_total_relation_size('idempotency_keys')::bigint / 1048576 AS total_mb
         FROM idempotency_keys`,
      [TENANT],
    );
    evidence.push(`seed (counted in the database): ${JSON.stringify(r.rows[0])}`);
    expect(r.rows[0]!["total"]).toBe(TOTAL);
    expect(r.rows[0]!["probed_tenant_no_store"]).toBe(NULL_STORE_ROWS);
  });

  it("explains find: a hit with a store, a hit with no store and a miss", async () => {
    if (skipped()) return;
    await explained("hit, store_id set", async () => {
      expect((await mirror.find(storeHit))?.result.status).toBe(201);
    });
    await explained("hit, store_id NULL", async () => {
      expect((await mirror.find(nullHit))?.result.status).toBe(201);
    });
    await explained("miss", async () => {
      expect(await mirror.find(miss)).toBeNull();
    });
  }, 300_000);

  it.each([
    ["store_id set", storeOf(G)],
    ["store_id NULL", null],
  ] as const)("explains complete (the claim UPDATE) with %s", async (what, storeId) => {
    if (skipped()) return;
    const row = {
      tenantId: TENANT,
      storeId,
      clientId: clientOf(G),
      key: `idem-claim-${what}`,
      fingerprint: hash(`claim-${what}`),
      expiresAt: new Date(Date.now() + 60_000),
    };
    await mirror.claim(row);
    await explained(`complete, ${what}`, async () => {
      await mirror.insert({
        ...row,
        expiresAt: new Date(Date.now() + 86_400_000),
        claimExpiresAt: row.expiresAt,
        result: { status: 201, body: { ok: true } },
      });
    });
    const done = await mirror.find(row);
    expect(done?.result.status).toBe(201);
  }, 300_000);

  it(`times ${TIMED_CALLS} warm finds of each kind`, async () => {
    if (skipped()) return;
    for (const [what, params] of [
      ["hit, store_id set", storeHit],
      ["hit, store_id NULL", nullHit],
      ["miss", miss],
    ] as const) {
      const ms: number[] = [];
      for (let i = 0; i < TIMED_CALLS; i += 1) {
        const t0 = performance.now();
        await mirror.find(params);
        ms.push(performance.now() - t0);
      }
      evidence.push(`find ${what}: ${timingSummary(ms)} (whole call: pool checkout, BEGIN, GUCs, SELECT, COMMIT)`);
    }
  }, 300_000);
});
