/**
 * Jira RT-1766 (PERF-BE-07) — console sales column filters at about 10,000 sales in one store's range.
 *
 * Before RT-1766 a `sale_number` or `sync_status` filter read the newest SCAN_LIMIT_DEFAULT (500) sales of the
 * range and matched them in JS, so a receipt older than 500 newer sales was not on page 1 (and the Admin-Console
 * search page never follows the cursor). Both are now SQL predicates.
 *
 * What it does:
 *   1. Seeds ONE store with SALES sales over 31 business days (the widest range the contract allows) and one target
 *      sale, the oldest of the range, with a receipt number and `failed-needs-repair`. `ANALYZE`.
 *   2. Calls the real `ConsoleSalesReadService.list` on the NOBYPASSRLS `app_test` role (RLS in force) as a
 *      session platform admin (tenant-wide, RT-1470), filtered by the target's sale number, then by its sync status.
 *   3. Prints `EXPLAIN (ANALYZE, BUFFERS)` of the list statement, run on the same client and transaction as the real
 *      call, and the call timings, between `RT-1766 PERF EVIDENCE` markers.
 *
 * Asserts behaviour only (page 1 holds the target, no cursor); never wall time or plan shape.
 *
 * Docker policy: hard failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { performance } from "node:perf_hooks";

import { Pool, type PoolClient } from "pg";

import { ConsoleSalesReadService } from "../../src/console-sales/console-sales.service";
import { SCAN_LIMIT_DEFAULT, type ConsoleSaleFilters } from "../../src/console-sales/console-sales.query";
import type { ResolvedContext } from "../../src/context/types";
import { MembershipRepository } from "../../src/context/membership.repository";
import { startPgEnvOrSkip } from "../_helpers/device-module-app";
import { stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import { ACTOR_A, STORE_A_X, TENANT_A, seedCatalogIsolationFixture } from "../catalog/__support__/isolation-harness";
import { saleErpAdapter } from "../../src/erp-sync/erpnext-posting/sale-erp.adapter";

const SALES = 10_000;
const RANGE = { from: "2026-08-01", to: "2026-08-31" } as const;
const TARGET = "0a000000-0000-7000-8000-000000176601";
const TARGET_NUMBER = "PERF-1766-OLDEST";
const ZERO_HASH = "0".repeat(64);

/** A session platform admin: tenant-wide in its tenant (RT-1470), no membership lookup. */
const CONTEXT: ResolvedContext = {
  userId: ACTOR_A,
  tenantId: TENANT_A,
  storeId: null,
  isPlatformAdmin: true,
  source: "session",
  storeAccess: { kind: "all" },
};

const NO_FILTERS: ConsoleSaleFilters = {
  ...RANGE,
  saleNumber: null,
  syncStatus: null,
  voided: null,
  returnState: null,
  erpPostingState: null,
  operatorUserId: null,
};

let env: PgTestEnv | null = null;
let admin: Pool;
let service: ConsoleSalesReadService;
const explained: string[] = [];
let capture: string | null = null;

const skipped = (): boolean => env === null;

/** A pool whose clients also print `EXPLAIN (ANALYZE, BUFFERS)` of the console list statement while `capture` is set. */
function explainingPool(real: Pool): Pool {
  const wrapped = new WeakSet<PoolClient>();
  const wrap = (client: PoolClient): PoolClient => {
    if (wrapped.has(client)) return client;
    wrapped.add(client);
    const query = client.query.bind(client) as (text: unknown, values?: unknown) => Promise<unknown>;
    (client as unknown as { query: unknown }).query = async (text: unknown, values?: unknown) => {
      const result = await query(text, values);
      if (capture !== null && typeof text === "string" && !text.startsWith("EXPLAIN") && text.includes("ORDER BY s.business_date DESC")) {
        const plan = (await query(`EXPLAIN (ANALYZE, BUFFERS) ${text}`, values)) as { rows: Array<Record<string, string>> };
        explained.push(`--- ${capture}\n${plan.rows.map((r) => r["QUERY PLAN"]).join("\n")}`);
      }
      return result;
    };
    return client;
  };
  return new Proxy(real, {
    get(target, prop, receiver) {
      if (prop === "connect") return async () => wrap(await target.connect());
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

async function seed(pool: Pool): Promise<void> {
  // SALES plain sales spread evenly over the 31-day range, all newer than the target.
  // Every sale carries a receipt snapshot (0047 all-or-none CHECK), as a POS sale does.
  await pool.query(
    `INSERT INTO sales
       (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date,
        source_system, external_id, payload_hash, created_by, sync_status, tender_count,
        receipt_sale_number, receipt_terminal_label, receipt_settled_at, receipt_branch_name,
        receipt_branch_address, receipt_tax_registration_id)
     SELECT gen_random_uuid(), $1, $2, 'EGP', 1.00, t, (t AT TIME ZONE 'UTC')::date,
            'rt1766-perf', 'perf-' || g, $3, $4, CASE WHEN g % 97 = 0 THEN 'captured' ELSE 'synced' END, 0,
            'PERF-' || g, 'till-1', t, 'Branch', 'Address', 'TAX-1'
       FROM generate_series(1, $5::int) AS g,
            LATERAL (SELECT timestamptz '2026-08-01T06:00:00Z' + (g * (interval '30 days 17 hours' / $5::int)) AS t) ts`,
    [TENANT_A, STORE_A_X, ZERO_HASH, ACTOR_A, SALES],
  );
  await pool.query(
    `INSERT INTO sales
       (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date,
        source_system, external_id, payload_hash, created_by, sync_status, tender_count,
        receipt_sale_number, receipt_terminal_label, receipt_settled_at, receipt_branch_name,
        receipt_branch_address, receipt_tax_registration_id)
     VALUES ($1, $2, $3, 'EGP', 1.00, '2026-08-01T01:00:00Z', '2026-08-01', 'rt1766-perf', 'perf-target', $4, $5,
             'failed-needs-repair', 0, $6, 'till-1', '2026-08-01T01:00:00Z', 'Branch', 'Address', 'TAX-1')`,
    [TARGET, TENANT_A, STORE_A_X, ZERO_HASH, ACTOR_A, TARGET_NUMBER],
  );
  await pool.query(`ANALYZE sales`);
}

async function timedList(label: string, filters: Partial<ConsoleSaleFilters>): Promise<{ refs: string[]; nextCursor: string | null; ms: number[] }> {
  const run = () =>
    service.list({ tenantId: TENANT_A, context: CONTEXT, storeId: STORE_A_X, filters: { ...NO_FILTERS, ...filters }, cursor: null, pageSize: 50 });
  const ms: number[] = [];
  let page = await run();
  for (let i = 0; i < 3; i += 1) {
    const t0 = performance.now();
    page = await run();
    ms.push(performance.now() - t0);
  }
  capture = label;
  await run();
  capture = null;
  return { refs: page.items.map((i) => i.saleRef), nextCursor: page.nextCursor, ms };
}

beforeAll(async () => {
  env = await startPgEnvOrSkip("RT-1766 console sales filter performance");
  if (env === null) return;
  admin = new Pool({ connectionString: env.adminUri });
  await seedCatalogIsolationFixture(env);
  await admin.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'perf-a@fixture.invalid', NULL) ON CONFLICT DO NOTHING`, [ACTOR_A]);
  await seed(admin);
  const app = env.app as unknown as Pool;
  service = new ConsoleSalesReadService(explainingPool(app), new MembershipRepository(app), saleErpAdapter, SCAN_LIMIT_DEFAULT);
}, 600_000);

afterAll(async () => {
  if (admin) await admin.end().catch(() => undefined);
  if (env) await stopPgEnv(env);
}, 60_000);

describe("RT-1766 console sales column filters at 10,000 sales in the range", () => {
  it("the target is older than far more than the scan limit of newer sales", async () => {
    if (skipped()) return;
    const r = await admin.query<{ newer: number }>(
      `SELECT count(*)::int AS newer FROM sales
        WHERE tenant_id = $1 AND store_id = $2 AND business_date BETWEEN $3 AND $4 AND id <> $5`,
      [TENANT_A, STORE_A_X, RANGE.from, RANGE.to, TARGET],
    );
    expect(r.rows[0]!.newer).toBe(SALES);
    expect(r.rows[0]!.newer).toBeGreaterThan(SCAN_LIMIT_DEFAULT * 10);
  });

  it("finds the oldest sale on page 1 by sale_number and by sync_status, and prints the plans", async () => {
    if (skipped()) return;
    const bySaleNumber = await timedList("sale_number filter", { saleNumber: TARGET_NUMBER });
    const bySyncStatus = await timedList("sync_status filter", { syncStatus: "failed-needs-repair" });
    const unfiltered = await timedList("unfiltered (baseline, page_size 50)", {});
    const f = (ms: number[]): string => ms.map((m) => m.toFixed(1)).join(", ");
    const lines = [
      "=== RT-1766 PERF EVIDENCE ===",
      `sales_in_range=${SALES + 1} range=${RANGE.from}..${RANGE.to} page_size=50 scan_limit=${SCAN_LIMIT_DEFAULT} node=${process.version}`,
      `sale_number: refs=${bySaleNumber.refs.length} next_cursor=${bySaleNumber.nextCursor !== null} warm_ms=[${f(bySaleNumber.ms)}]`,
      `sync_status: refs=${bySyncStatus.refs.length} next_cursor=${bySyncStatus.nextCursor !== null} warm_ms=[${f(bySyncStatus.ms)}]`,
      `unfiltered: refs=${unfiltered.refs.length} next_cursor=${unfiltered.nextCursor !== null} warm_ms=[${f(unfiltered.ms)}]`,
      "--- EXPLAIN (ANALYZE, BUFFERS) of the list statement, as app_test under RLS",
      ...explained,
      "=== END RT-1766 PERF EVIDENCE ===",
    ];
    // Print first: a failed assertion must still leave the plans and timings behind.
    console.log(lines.join(String.fromCharCode(10)));

    expect(bySaleNumber.refs).toEqual([TARGET]);
    expect(bySaleNumber.nextCursor).toBeNull();
    expect(bySyncStatus.refs).toEqual([TARGET]);
    expect(bySyncStatus.nextCursor).toBeNull();
    expect(unfiltered.refs).toHaveLength(50);
    // The plans are evidence, not a gate: with no receipt_sale_number index the planner may
    // legitimately choose a heap scan of one store's range at this size.
    expect(explained).toHaveLength(3);
  }, 300_000);
});
