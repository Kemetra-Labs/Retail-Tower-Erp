/**
 * Jira RT-1768 (performance audit 2026-12-09, PERF-WK-04; Wave 0 "measure first") — the sale
 * re-drive sweep's statements (src/sales/sale-redrive.repository.ts) on a tenant with 90 days of
 * history.
 *
 * The audit graded PERF-WK-04 B: the sweep runs every 5 minutes and its candidate reads (and the
 * outbox `payload->>'source_ref_id'` probes) may scan the tenant's whole history, but no plan on
 * realistic data existed. This spec records the plans. It adds no index and asserts no timing.
 *
 * What it does:
 *   1. Seeds one tenant (two stores) with 150,000 processed sales spread over 90 days, a posting row
 *      for almost every one, one posting-requested event per sale (delivered, or dead-lettered /
 *      pending for the few without a posting row) plus one unrelated event per sale, 3,000 voids,
 *      3,000 refunds and 3,000 returns the same way, and 500 old resolved needs-repair dead letters.
 *      Inside the sweep's window it leaves 40 unprocessed sales, 20 sales repaired an hour ago, and
 *      the dead-lettered sources without a posting row. A second tenant holds 20,000 sales. Then
 *      `VACUUM ANALYZE`.
 *   2. Calls the real `PgSaleRedriveRepository` on the NOBYPASSRLS `app_test` role, under the tenant's
 *      GUC as the worker does, and prints `EXPLAIN (ANALYZE, BUFFERS)` of every distinct candidate
 *      statement, captured on the client and transaction of the real call: findUnprocessedSales, and
 *      the missing-intent read for `sales` (sale_post) and for `sale_voids`, `sale_refunds` and
 *      `sale_returns` (reversal). The emits and the advisory lock are not explained.
 *   3. Times further sweeps (steady state: the re-emitted events are now pending, so nothing more is
 *      emitted) through the real repository.
 *
 * The evidence is printed between `RT-1768 REDRIVE EVIDENCE` markers before any assertion. It runs
 * in bc/db-package (the worker suite), not bc/db-integration (the API suite).
 * Assertions: the stranded sales found, intents re-emitted, five plans captured, role without
 * RLS bypass.
 *
 * Docker policy mirrors the other worker DB specs: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import { performance } from "node:perf_hooks";

import type { Pool } from "pg";

import {
  explainCapture,
  timingSummary,
  type ExplainCapture,
} from "../../../../packages/db/__tests__/_helpers/explain-capture";
import {
  applyAllUpAndCreateAppRole,
  startPgEnv,
  stopPgEnv,
  type PgTestEnv,
} from "../../../../packages/db/__tests__/_helpers/postgres-container";
import { PgPostingIntentRedriveRepository } from "../../src/erp-sync/erpnext-posting/posting-intent-redrive.repository";
import { PgSaleRedriveRepository } from "../../src/sales/sale-redrive.repository";

const TENANT = "4e570000-0000-7000-8000-000017680a01";
const STORE_1 = "4e570000-0000-7000-8000-000017680b01";
const STORE_2 = "4e570000-0000-7000-8000-000017680b02";
const TENANT_2 = "4e570000-0000-7000-8000-000017680a02";
const STORE_T2 = "4e570000-0000-7000-8000-000017680b03";
const ACTOR = "4e570000-0000-7000-8000-000017680c01";

const WINDOW = { minAgeMs: 15 * 60 * 1000, maxAgeMs: 7 * 24 * 60 * 60 * 1000 };
const BATCH = 100;
const SALES = 150_000;
const SALES_T2 = 20_000;
const HISTORY_MINUTES = 90 * 24 * 60;
const STRANDED = 40;
const REPAIRED = 20;
const TIMED_SWEEPS = 5;

let env: PgTestEnv | null = null;
let skip = false;
let capture: ExplainCapture;
let repo: PgSaleRedriveRepository;
const evidence: string[] = [];

const label = (sql: string): string | null => {
  if (sql.includes("FROM sale_sync_deadletters d")) return "findUnprocessedSales";
  const missing = /SELECT id, sale_id, store_id FROM \(\s*SELECT src\.id, [^)]*? FROM (sales|sale_voids|sale_refunds|sale_returns) src/.exec(sql);
  return missing ? `missing intents (${missing[1]})` : null;
};

/** Processed sales g = 1..n, spread over 90 days: g minutes ago modulo the history. */
async function seedSales(admin: Pool, tenant: string, prefix: string, n: number): Promise<void> {
  await admin.query(
    `INSERT INTO sales
       (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date, source_system,
        external_id, payload_hash, created_by, created_at)
     SELECT gen_random_uuid(), $1::uuid, CASE WHEN g % 3 = 0 THEN $2::uuid ELSE $3::uuid END, 'EGP', 10,
            now() - (g % ${HISTORY_MINUTES}) * interval '1 minute', current_date, 'pos-rt1768', $4 || g, repeat('0', 64), $5::uuid,
            now() - (g % ${HISTORY_MINUTES}) * interval '1 minute'
       FROM generate_series(1, ${n}) g`,
    [tenant, tenant === TENANT ? STORE_2 : STORE_T2, tenant === TENANT ? STORE_1 : STORE_T2, prefix, ACTOR],
  );
  await admin.query(
    `UPDATE sales SET processed_at = created_at + interval '1 minute', sync_status = 'synced'
      WHERE tenant_id = $1 AND external_id LIKE $2 || '%'`,
    [tenant, prefix],
  );
}

/**
 * Posting rows and posting-requested events for one source table. A source whose number g has
 * g % 1000 = `missingAt` has no posting row; its event is dead-lettered when g % 2000 = `missingAt`,
 * pending otherwise. Every other source has a posting row and a delivered event.
 */
async function seedPostings(admin: Pool, table: string, kind: "sale_post" | "reversal", missingAt: number): Promise<void> {
  const g = `substring(src.external_id from '[0-9]+$')::int`;
  const saleId = table === "sales" ? "src.id" : "src.sale_id";
  await admin.query(
    `INSERT INTO erpnext_posting_status
       (tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash, status,
        document_ref, posted_at, created_at)
     SELECT src.tenant_id, src.store_id, ${saleId}, $2, src.id, 'pos-rt1768', src.external_id, repeat('a', 64), 'posted',
            'DOC-' || src.external_id, src.created_at + interval '2 minutes', src.created_at + interval '1 minute'
       FROM ${table} src
      WHERE src.tenant_id = $1 AND ${g} % 1000 <> $3`,
    [TENANT, kind, missingAt],
  );
  await admin.query(
    `INSERT INTO outbox_events (event_id, tenant_id, store_id, event_type, payload, delivery_state, attempts, created_at)
     SELECT gen_random_uuid(), src.tenant_id, src.store_id, 'erpnext.posting.requested',
            jsonb_build_object('sale_id', ${saleId}, 'store_id', src.store_id, 'kind', $2::text, 'source_ref_id', src.id),
            CASE WHEN ${g} % 1000 <> $3 THEN 'delivered' WHEN ${g} % 2000 = $3 THEN 'dead_lettered' ELSE 'pending' END,
            CASE WHEN ${g} % 1000 <> $3 THEN 1 ELSE 5 END, src.created_at
       FROM ${table} src
      WHERE src.tenant_id = $1`,
    [TENANT, kind, missingAt],
  );
}

async function seed(admin: Pool): Promise<void> {
  await admin.query(
    `INSERT INTO tenants (id, slug, name) VALUES ($1, 'rt1768-redrive', 'RT-1768 redrive'), ($2, 'rt1768-redrive-2', 'RT-1768 redrive 2')`,
    [TENANT, TENANT_2],
  );
  await admin.query(
    `INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $4, 'RT1768-1', 'Store 1'), ($2, $4, 'RT1768-2', 'Store 2'),
       ($3, $5, 'RT1768-T2', 'Store T2')`,
    [STORE_1, STORE_2, STORE_T2, TENANT, TENANT_2],
  );
  await seedSales(admin, TENANT, "rt1768-s-", SALES);
  await seedSales(admin, TENANT_2, "rt1768-t2-", SALES_T2);

  // Reversal sources on distinct sales: voids on g % 50 = 1, refunds on 2, returns on 3, five minutes after the sale.
  const on = (r: number): string =>
    `FROM sales s WHERE s.tenant_id = $1 AND s.external_id LIKE 'rt1768-s-%'
        AND substring(s.external_id from '[0-9]+$')::int % 50 = ${r}`;
  await admin.query(
    `INSERT INTO sale_voids (id, sale_id, tenant_id, store_id, business_date, source_system, external_id, payload_hash, created_by, created_at)
     SELECT gen_random_uuid(), s.id, s.tenant_id, s.store_id, current_date, 'pos-rt1768', 'void-' || s.external_id, repeat('0', 64), $2,
            s.created_at + interval '5 minutes' ${on(1)}`,
    [TENANT, ACTOR],
  );
  await admin.query(
    `INSERT INTO sale_refunds (id, sale_id, tenant_id, store_id, pos_refund_amount, currency_code, source_system, external_id, payload_hash,
                               created_by, created_at)
     SELECT gen_random_uuid(), s.id, s.tenant_id, s.store_id, 5.00, 'EGP', 'pos-rt1768', 'refund-' || s.external_id, repeat('0', 64), $2,
            s.created_at + interval '5 minutes' ${on(2)}`,
    [TENANT, ACTOR],
  );
  await admin.query(
    `INSERT INTO sale_returns (id, sale_id, tenant_id, store_id, return_seq, business_date, currency_code, return_total, source_system,
                               external_id, payload_hash, created_by, created_at)
     SELECT gen_random_uuid(), s.id, s.tenant_id, s.store_id, 1, current_date, 'EGP', 5.00, 'pos-rt1768', 'return-' || s.external_id,
            repeat('0', 64), $2, s.created_at + interval '5 minutes' ${on(3)}`,
    [TENANT, ACTOR],
  );

  await seedPostings(admin, "sales", "sale_post", 0);
  await seedPostings(admin, "sale_voids", "reversal", 1);
  await seedPostings(admin, "sale_refunds", "reversal", 2);
  await seedPostings(admin, "sale_returns", "reversal", 3);
  // Volume the event-type predicate must skip: one unrelated delivered event per sale.
  await admin.query(
    `INSERT INTO outbox_events (event_id, tenant_id, store_id, event_type, payload, delivery_state, attempts, created_at)
     SELECT gen_random_uuid(), tenant_id, store_id, 'sale.captured', jsonb_build_object('sale_id', id), 'delivered', 1, created_at
       FROM sales`,
  );

  // Old repairs (outside the window): processed sales whose needs-repair row was resolved weeks ago.
  await admin.query(
    `INSERT INTO sale_sync_deadletters (sale_id, tenant_id, store_id, classification, reason_code, source_system, external_id,
                                        resolved_at, quarantined_at)
     SELECT id, tenant_id, store_id, 'needs-repair', 'validation_failure', source_system, external_id,
            created_at + interval '1 day', created_at
       FROM sales WHERE tenant_id = $1 AND external_id LIKE 'rt1768-s-%'
        AND substring(external_id from '[0-9]+$')::int % 300 = 7
        AND created_at < now() - interval '30 days'`,
    [TENANT],
  );
  // Stranded inside the window: unprocessed sales captured one to two hours ago.
  await admin.query(
    `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date, source_system, external_id,
                        payload_hash, created_by, created_at)
     SELECT gen_random_uuid(), $1, $2, 'EGP', 10, now() - interval '90 minutes', current_date, 'pos-rt1768', 'rt1768-stranded-' || g,
            repeat('0', 64), $3, now() - (60 + g) * interval '1 minute'
       FROM generate_series(1, ${STRANDED}) g`,
    [TENANT, STORE_1, ACTOR],
  );
  // Repaired an hour ago: captured 30 days ago (outside the window), failed-retryable, needs-repair row resolved.
  await admin.query(
    `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date, source_system, external_id,
                        payload_hash, created_by, created_at)
     SELECT gen_random_uuid(), $1, $2, 'EGP', 10, now() - interval '30 days', current_date, 'pos-rt1768', 'rt1768-repaired-' || g,
            repeat('0', 64), $3, now() - interval '30 days'
       FROM generate_series(1, ${REPAIRED}) g`,
    [TENANT, STORE_2, ACTOR],
  );
  await admin.query(
    `UPDATE sales SET sync_status = 'failed-retryable' WHERE tenant_id = $1 AND external_id LIKE 'rt1768-repaired-%'`,
    [TENANT],
  );
  await admin.query(
    `INSERT INTO sale_sync_deadletters (sale_id, tenant_id, store_id, classification, reason_code, source_system, external_id,
                                        resolved_at, quarantined_at)
     SELECT id, tenant_id, store_id, 'needs-repair', 'validation_failure', source_system, external_id,
            now() - interval '1 hour', created_at
       FROM sales WHERE tenant_id = $1 AND external_id LIKE 'rt1768-repaired-%'`,
    [TENANT],
  );
  for (const table of ["sales", "sale_voids", "sale_refunds", "sale_returns", "erpnext_posting_status", "outbox_events", "sale_sync_deadletters"]) {
    await admin.query(`VACUUM ANALYZE ${table}`);
  }
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
    await applyAllUpAndCreateAppRole(env);
  } catch (err) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      skip = true;
      // eslint-disable-next-line no-console
      console.warn(`[sale-redrive.explain.integration.spec] Docker unavailable: ${String(err)}`);
      return;
    }
    throw err;
  }
  const t0 = performance.now();
  await seed(env.admin);
  evidence.push(`seed_ms=${(performance.now() - t0).toFixed(0)} node=${process.version}`);
  capture = explainCapture(env.app, label);
  repo = new PgSaleRedriveRepository(capture.pool, new PgPostingIntentRedriveRepository(capture.pool));
}, 600_000);

afterAll(async () => {
  if (evidence.length > 0) {
    // eslint-disable-next-line no-console
    console.log(["=== RT-1768 REDRIVE EVIDENCE ===", ...evidence, "=== END RT-1768 REDRIVE EVIDENCE ==="].join("\n"));
  }
  if (env) await stopPgEnv(env);
}, 60_000);

describe("RT-1768 — sale re-drive statements on a tenant with 90 days of history", () => {
  it("seeds the intended tenant", async () => {
    if (skip) return;
    const r = await env!.admin.query<Record<string, number>>(
      `SELECT (SELECT count(*) FROM sales WHERE tenant_id = $1)::int AS sales,
              (SELECT count(*) FROM sales WHERE tenant_id = $1 AND processed_at IS NULL)::int AS unprocessed,
              (SELECT count(*) FROM sale_voids WHERE tenant_id = $1)::int AS voids,
              (SELECT count(*) FROM sale_refunds WHERE tenant_id = $1)::int AS refunds,
              (SELECT count(*) FROM sale_returns WHERE tenant_id = $1)::int AS returns,
              (SELECT count(*) FROM erpnext_posting_status WHERE tenant_id = $1)::int AS posting_rows,
              (SELECT count(*) FROM outbox_events WHERE tenant_id = $1)::int AS outbox_events,
              (SELECT count(*) FROM outbox_events WHERE tenant_id = $1 AND delivery_state = 'dead_lettered')::int AS dead_lettered,
              (SELECT count(*) FROM sale_sync_deadletters WHERE tenant_id = $1)::int AS deadletters,
              (SELECT count(*) FROM sales)::int AS sales_all_tenants`,
      [TENANT],
    );
    evidence.push(`seed (counted in the database): ${JSON.stringify(r.rows[0])}`);
    expect(r.rows[0]!["sales"]).toBe(SALES + STRANDED + REPAIRED);
    expect(r.rows[0]!["unprocessed"]).toBe(STRANDED + REPAIRED);
  });

  it("explains the five candidate statements of one sweep", async () => {
    if (skip) return;
    capture.arm();
    let found: Awaited<ReturnType<PgSaleRedriveRepository["findUnprocessedSales"]>>;
    let reemitted: Awaited<ReturnType<PgSaleRedriveRepository["reemitMissingIntents"]>>;
    try {
      found = await repo.findUnprocessedSales(TENANT, WINDOW, BATCH);
      reemitted = await repo.reemitMissingIntents(TENANT, WINDOW, BATCH);
    } finally {
      capture.disarm();
    }
    evidence.push(`first sweep: found=${found.length} reemitted=${JSON.stringify(reemitted)}`);
    for (const p of capture.plans) {
      evidence.push(`--- EXPLAIN (ANALYZE, BUFFERS) ${p.label} (role=${p.role} bypassrls=${p.bypassRls})`, p.plan);
    }

    expect(capture.plans.map((p) => p.label)).toEqual([
      "findUnprocessedSales",
      "missing intents (sales)",
      "missing intents (sale_voids)",
      "missing intents (sale_refunds)",
      "missing intents (sale_returns)",
    ]);
    for (const p of capture.plans) expect(p.bypassRls).toBe(false);
    expect(found).toHaveLength(STRANDED + REPAIRED);
    expect(reemitted.salePost).toBeGreaterThan(0);
    expect(reemitted.reversal).toBeGreaterThan(0);
  }, 300_000);

  it(`times ${TIMED_SWEEPS} steady-state sweeps`, async () => {
    if (skip) return;
    const find: number[] = [];
    const reemit: number[] = [];
    for (let i = 0; i < TIMED_SWEEPS; i += 1) {
      let t0 = performance.now();
      await repo.findUnprocessedSales(TENANT, WINDOW, BATCH);
      find.push(performance.now() - t0);
      t0 = performance.now();
      const again = await repo.reemitMissingIntents(TENANT, WINDOW, BATCH);
      reemit.push(performance.now() - t0);
      expect(again).toEqual({ salePost: 0, reversal: 0 });
    }
    evidence.push(`findUnprocessedSales: ${timingSummary(find)}`, `reemitMissingIntents (4 reads, nothing to emit): ${timingSummary(reemit)}`);
  }, 300_000);
});
