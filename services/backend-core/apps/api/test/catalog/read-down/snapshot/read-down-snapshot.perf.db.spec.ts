/**
 * Jira RT-1768 (performance audit 2026-12-09, PERF-BE-01; Wave 0 "measure first") — the POS catalog
 * read-down snapshot page at 10,000 and 50,000 SKUs, with change-log history.
 *
 * The audit graded PERF-BE-01 (the per-row `max(sequence)` subquery over `catalog_change_log`, which
 * has no `product_id` index) B because no plan on realistic data existed. This spec records that
 * plan. It adds no index and asserts no timing.
 *
 * What it does:
 *   1. Starts its own Postgres (isolated: the 50k seed must not load the shared server the other spec
 *      files clone from) and sets a per-statement timeout on its database, so a pathological page
 *      prints as a timeout instead of hanging the CI shard.
 *   2. Seeds tenant A with 10,000 priced products, each with a SKU and a barcode alias, a store
 *      override on every tenth product at the measured store and on every seventh at the other store,
 *      and three price changes per product. The 0015 triggers write `catalog_change_log` for each of
 *      those writes, so the history is the one production builds: about 6 rows per product, tenant-wide
 *      and store-scoped. Then `ANALYZE`.
 *   3. At 10k: walks the whole snapshot through the real `ReadDownService` on the NOBYPASSRLS
 *      `app_test` role (pages of 500 cold and warm, pages of 1000 warm) and prints the timings.
 *   4. Prints `EXPLAIN (ANALYZE, BUFFERS)` of page 3 of a 500-row walk, captured on the client and
 *      transaction of the real call (packages/db/__tests__/_helpers/explain-capture.ts: tenant and
 *      store GUCs, bind values and role are the real ones).
 *   5. Grows the tenant to 50,000 products the same way and `ANALYZE`. At 50k a whole walk is not
 *      bounded (each row's subquery may scan the tenant's change log), so it times pages 1 to 3 of a
 *      500-row walk (the oldest products, whose log rows lie deepest) and explains page 3.
 *
 * Each block of evidence is printed as soon as it exists, between `RT-1768 READ-DOWN EVIDENCE`
 * markers, before any assertion. The assertions hold only what cannot flip with the planner: the
 * seeded products are served, the plan reads the two relations, and the role does not bypass RLS.
 *
 * Docker policy: hard failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { performance } from "node:perf_hooks";

import type { Pool } from "pg";

import {
  explainCapture,
  timingSummary,
  type CapturedPlan,
  type ExplainCapture,
} from "../../../../../../packages/db/__tests__/_helpers/explain-capture";
import { ReadDownService } from "../../../../src/catalog/read-down/read-down.service";
import { PricingSellPathAdapter } from "../../../../src/pricing/pricing-sell-path.adapter";
import {
  applyAllUpAndCreateAppRole,
  startPgEnv,
  stopPgEnv,
  type PgTestEnv,
} from "../../../_helpers/postgres-container";
import {
  ACTOR_A,
  STORE_A_X,
  STORE_A_Y,
  TENANT_A,
  seedCatalogIsolationFixture,
} from "../../__support__/isolation-harness";

const BASE = 0x176800000000;
const PRICE_PASSES = 3;
/** Per statement, on this spec's own database only: a page slower than this is reported, not waited for. */
const STATEMENT_TIMEOUT = "240s";
const OURS = "0a000000-0000-7000-8000-1768";

let env: PgTestEnv | null = null;
let capture: ExplainCapture;
let service: ReadDownService;

const skipped = (): boolean => env === null;

function print(lines: readonly string[]): void {
  // eslint-disable-next-line no-console
  console.log(["=== RT-1768 READ-DOWN EVIDENCE ===", ...lines, "=== END RT-1768 READ-DOWN EVIDENCE ==="].join("\n"));
}

/** The snapshot page statement (resolveProducts): the only one that reads tenant_products with the change-log subquery. */
const pageLabel = (sql: string): string | null =>
  sql.includes("FROM tenant_products tp") && sql.includes("catalog_change_log ccl") ? "SNAPSHOT PAGE" : null;

/** Seeds products g in (from, to]: the product, two aliases, overrides and price history (each write logs a change). */
async function seedProducts(admin: Pool, from: number, to: number): Promise<void> {
  const pid = `('0a000000-0000-7000-8000-' || lpad(to_hex(${BASE}::bigint + g), 12, '0'))::uuid`;
  const range = `generate_series(${from + 1}, ${to}) g`;
  await admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, default_price, default_currency_code, created_by, updated_by)
     SELECT ${pid}, $1::uuid, 'rt1768 perf ' || g, 'standard', 10.00, 'EGP', $2::uuid, $2::uuid FROM ${range}`,
    [TENANT_A, ACTOR_A],
  );
  await admin.query(
    `INSERT INTO product_aliases (tenant_id, product_id, identifier_type, value, created_by)
     SELECT $1::uuid, ${pid}, 'sku', 'RT1768-SKU-' || g, $2::uuid FROM ${range}
     UNION ALL
     SELECT $1::uuid, ${pid}, 'barcode', (6220000000000 + g)::text, $2::uuid FROM ${range}`,
    [TENANT_A, ACTOR_A],
  );
  await admin.query(
    `INSERT INTO store_product_overrides (tenant_id, store_id, product_id, price, currency_code, created_by, updated_by)
     SELECT $1::uuid, $3::uuid, ${pid}, 9.50, 'EGP', $2::uuid, $2::uuid FROM ${range} WHERE g % 10 = 0
     UNION ALL
     SELECT $1::uuid, $4::uuid, ${pid}, 11.00, 'EGP', $2::uuid, $2::uuid FROM ${range} WHERE g % 7 = 0`,
    [TENANT_A, ACTOR_A, STORE_A_X, STORE_A_Y],
  );
  for (let pass = 1; pass <= PRICE_PASSES; pass += 1) {
    await admin.query(
      `UPDATE tenant_products SET default_price = default_price + 1, updated_by = $2::uuid
        WHERE tenant_id = $1::uuid AND id IN (SELECT ${pid} FROM ${range})`,
      [TENANT_A, ACTOR_A],
    );
  }
  await admin.query(`ANALYZE tenant_products, product_aliases, store_product_overrides, catalog_change_log`);
}

async function counts(admin: Pool): Promise<Record<string, number>> {
  const r = await admin.query<Record<string, number>>(
    `SELECT (SELECT count(*) FROM tenant_products WHERE tenant_id = $1)::int AS products,
            (SELECT count(*) FROM product_aliases WHERE tenant_id = $1)::int AS aliases,
            (SELECT count(*) FROM store_product_overrides WHERE tenant_id = $1)::int AS overrides,
            (SELECT count(*) FROM catalog_change_log WHERE tenant_id = $1)::int AS change_log_rows,
            (SELECT count(*) FROM catalog_change_log WHERE tenant_id = $1 AND (store_id = $2 OR store_id IS NULL))::int
              AS change_log_rows_visible_to_store`,
    [TENANT_A, STORE_A_X],
  );
  return r.rows[0]!;
}

interface Pages {
  readonly pageMs: number[];
  readonly productIds: string[];
  /** Tokens to continue after the last page read; pageToken null when the walk is complete. */
  cursorToken: string | null;
  pageToken: string | null;
}

/** Reads up to `maxPages` pages of `limit` rows (all pages when `maxPages` is Infinity). */
async function readPages(limit: number, maxPages: number): Promise<Pages & { totalMs: number }> {
  const pages: Pages = { pageMs: [], productIds: [], cursorToken: null, pageToken: null };
  const start = performance.now();
  do {
    const t0 = performance.now();
    const page: Awaited<ReturnType<ReadDownService["getSnapshot"]>> = await service.getSnapshot(TENANT_A, STORE_A_X, {
      limit,
      cursorToken: pages.cursorToken,
      pageToken: pages.pageToken,
    });
    pages.pageMs.push(performance.now() - t0);
    for (const item of page.items) pages.productIds.push(item.product_id);
    pages.cursorToken = page.cursor;
    pages.pageToken = page.next_page_token;
  } while (pages.pageToken !== null && pages.pageMs.length < maxPages);
  return { ...pages, totalMs: performance.now() - start };
}

/** Explains page 3 of a 500-row walk (pages 1 and 2 are read with the capture off). */
async function explainPage3(): Promise<CapturedPlan | null> {
  const first = await readPages(500, 2);
  const before = capture.plans.length;
  capture.arm();
  try {
    await service.getSnapshot(TENANT_A, STORE_A_X, { limit: 500, cursorToken: first.cursorToken, pageToken: first.pageToken });
  } finally {
    capture.disarm();
  }
  return capture.plans.length === before + 1 ? capture.plans[before]! : null;
}

const ours = (ids: readonly string[]): number => ids.filter((id) => id.startsWith(OURS)).length;

beforeAll(async () => {
  try {
    env = await startPgEnv({ isolated: true });
  } catch (err: unknown) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] !== "1") throw err;
    // eslint-disable-next-line no-console
    console.warn(`\n[RT-1768 read-down snapshot EXPLAIN] Docker NOT AVAILABLE — skipping: ${String(err)}\n`);
    return;
  }
  await applyAllUpAndCreateAppRole(env);
  await env.admin.query(`ALTER DATABASE ${env.database} SET statement_timeout = '${STATEMENT_TIMEOUT}'`);
  await seedCatalogIsolationFixture(env);
  capture = explainCapture(env.app as unknown as Pool, pageLabel);
  service = new ReadDownService(capture.pool, new PricingSellPathAdapter());
}, 300_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 120_000);

describe("RT-1768 — POS catalog snapshot page at 10k and 50k SKUs", () => {
  it("10,000 SKUs: walks the whole snapshot and explains page 3", async () => {
    if (skipped()) return;
    const t0 = performance.now();
    await seedProducts(env!.admin, 0, 10_000);
    const seen = await counts(env!.admin);
    const lines = [
      `--- scale=10000 SKUs seed_ms=${(performance.now() - t0).toFixed(0)} statement_timeout=${STATEMENT_TIMEOUT} node=${process.version}`,
      `seed (counted in the database): ${JSON.stringify(seen)}`,
    ];
    const walks: Array<{ limit: number; ids: readonly string[] }> = [];
    for (const [limit, run] of [[500, "cold"], [500, "warm"], [1000, "warm"]] as const) {
      const w = await readPages(limit, Infinity);
      walks.push({ limit, ids: w.productIds });
      lines.push(
        `limit=${limit} ${run} pages=${w.pageMs.length} items=${w.productIds.length} total_ms=${w.totalMs.toFixed(1)} ` +
          `page_ms ${timingSummary(w.pageMs)}`,
      );
    }
    print(lines);
    const plan = await explainPage3();
    if (plan) print([`--- EXPLAIN (ANALYZE, BUFFERS) SNAPSHOT PAGE 3 (limit 500) at 10000 SKUs, role=${plan.role} bypassrls=${plan.bypassRls}`, plan.plan]);

    for (const w of walks) expect(ours(w.ids)).toBe(10_000);
    expect(seen["change_log_rows"]).toBeGreaterThan(10_000 * 3);
    expect(plan).not.toBeNull();
    expect(plan!.bypassRls).toBe(false);
    expect(plan!.plan).toContain("tenant_products");
    expect(plan!.plan).toContain("catalog_change_log");
  }, 900_000);

  it("50,000 SKUs: times pages 1 to 3 and explains page 3", async () => {
    if (skipped()) return;
    const t0 = performance.now();
    await seedProducts(env!.admin, 10_000, 50_000);
    const seen = await counts(env!.admin);
    const lines = [
      `--- scale=50000 SKUs seed_ms=${(performance.now() - t0).toFixed(0)} statement_timeout=${STATEMENT_TIMEOUT}`,
      `seed (counted in the database): ${JSON.stringify(seen)}`,
    ];
    let served: string[] = [];
    for (const run of ["cold", "warm"]) {
      try {
        const w = await readPages(500, 3);
        served = w.productIds;
        lines.push(`limit=500 ${run} pages 1-3 items=${w.productIds.length} page_ms ${w.pageMs.map((ms) => ms.toFixed(1)).join(" ")}`);
      } catch (err: unknown) {
        lines.push(`limit=500 ${run} pages 1-3 FAILED: ${String(err)}`);
      }
    }
    print(lines);
    let plan: CapturedPlan | null = null;
    try {
      plan = await explainPage3();
      if (plan) print([`--- EXPLAIN (ANALYZE, BUFFERS) SNAPSHOT PAGE 3 (limit 500) at 50000 SKUs, role=${plan.role} bypassrls=${plan.bypassRls}`, plan.plan]);
    } catch (err: unknown) {
      print([`--- EXPLAIN of SNAPSHOT PAGE 3 at 50000 SKUs FAILED: ${String(err)}`]);
    }

    expect(seen["products"]).toBeGreaterThanOrEqual(50_000);
    expect(seen["change_log_rows"]).toBeGreaterThan(50_000 * 3);
    // Pages scan in id order: the fixture's own tenant-A products (ids below ours) take the first scanned rows.
    const lower = await env!.admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM tenant_products WHERE tenant_id = $1 AND id < $2::uuid`,
      [TENANT_A, `${OURS}00000001`],
    );
    expect(ours(served)).toBe(1500 - Math.min(1500, lower.rows[0]!.n));
    expect(plan).not.toBeNull();
    expect(plan!.bypassRls).toBe(false);
    expect(plan!.plan).toContain("catalog_change_log");
  }, 1_200_000);
});
