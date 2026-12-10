/**
 * Jira RT-1768 (performance audit 2026-12-09, PERF-BE-01; Wave 0 "measure first") — the POS catalog
 * read-down snapshot page at 10,000 and 50,000 SKUs, with change-log history.
 *
 * The audit graded PERF-BE-01 (the per-row `max(sequence)` subquery over `catalog_change_log`, which
 * has no `product_id` index) B because no plan on realistic data existed. This spec records that
 * plan. It adds no index and asserts no timing.
 *
 * What it does:
 *   1. Seeds tenant A with 10,000 priced products, each with a SKU and a barcode alias, a store
 *      override on every tenth product at the measured store and on every seventh at the other store,
 *      and three price changes per product. The 0015 triggers write `catalog_change_log` for each of
 *      those writes, so the history is the one production builds: about 7 rows per product, tenant-wide
 *      and store-scoped. Then `ANALYZE`.
 *   2. Walks the whole snapshot through the real `ReadDownService` on the NOBYPASSRLS `app_test`
 *      role (pages of 500 and of 1000, cold then warm) and prints the timings.
 *   3. Prints `EXPLAIN (ANALYZE, BUFFERS)` of one mid-walk 500-row page, captured on the client and
 *      transaction of the real call (test/_helpers explain-capture: tenant and store GUCs, bind values
 *      and role are the real ones).
 *   4. Grows the tenant to 50,000 products the same way, `ANALYZE`, and repeats 2 and 3.
 *
 * The evidence is printed between `RT-1768 READ-DOWN EVIDENCE` markers before any assertion. The
 * assertions hold only what cannot flip with the planner: every seeded product is served, the plan
 * reads the two relations, and the role does not bypass RLS.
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
} from "../../../../../../packages/db/__tests__/_helpers/explain-capture";
import { ReadDownService } from "../../../../src/catalog/read-down/read-down.service";
import { startPgEnvOrSkip } from "../../../_helpers/device-module-app";
import { stopPgEnv, type PgTestEnv } from "../../../_helpers/postgres-container";
import {
  ACTOR_A,
  STORE_A_X,
  STORE_A_Y,
  TENANT_A,
  seedCatalogIsolationFixture,
} from "../../__support__/isolation-harness";

const SCALES = [10_000, 50_000] as const;
const BASE = 0x176800000000;
const PRICE_PASSES = 3;

let env: PgTestEnv | null = null;
let capture: ExplainCapture;
let service: ReadDownService;
const evidence: string[] = [];

const skipped = (): boolean => env === null;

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

interface Walk {
  readonly totalMs: number;
  readonly pageMs: readonly number[];
  readonly productIds: readonly string[];
}

async function walk(limit: number): Promise<Walk> {
  const pageMs: number[] = [];
  const productIds: string[] = [];
  let cursorToken: string | null = null;
  let pageToken: string | null = null;
  const start = performance.now();
  do {
    const t0 = performance.now();
    const page: Awaited<ReturnType<ReadDownService["getSnapshot"]>> = await service.getSnapshot(TENANT_A, STORE_A_X, {
      limit,
      cursorToken,
      pageToken,
    });
    pageMs.push(performance.now() - t0);
    for (const item of page.items) productIds.push(item.product_id);
    cursorToken = page.cursor;
    pageToken = page.next_page_token;
  } while (pageToken !== null);
  return { totalMs: performance.now() - start, pageMs, productIds };
}

/** Explains page 3 of a 500-row walk (the first two pages are read with the capture off). */
async function explainMidWalkPage(): Promise<string> {
  const first = await service.getSnapshot(TENANT_A, STORE_A_X, { limit: 500 });
  const second = await service.getSnapshot(TENANT_A, STORE_A_X, {
    limit: 500,
    cursorToken: first.cursor,
    pageToken: first.next_page_token,
  });
  const before = capture.plans.length;
  capture.arm();
  try {
    await service.getSnapshot(TENANT_A, STORE_A_X, {
      limit: 500,
      cursorToken: second.cursor,
      pageToken: second.next_page_token,
    });
  } finally {
    capture.disarm();
  }
  expect(capture.plans.length).toBe(before + 1);
  return capture.plans[before]!.plan;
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

beforeAll(async () => {
  env = await startPgEnvOrSkip("RT-1768 read-down snapshot EXPLAIN");
  if (env === null) return;
  await seedCatalogIsolationFixture(env);
  await env.admin.query(
    `INSERT INTO users (id, email, password_hash) VALUES ($1, 'rt1768-a@fixture.invalid', NULL) ON CONFLICT DO NOTHING`,
    [ACTOR_A],
  );
  capture = explainCapture(env.app as unknown as Pool, pageLabel);
  service = new ReadDownService(capture.pool);
}, 120_000);

afterAll(async () => {
  if (evidence.length > 0) {
    // eslint-disable-next-line no-console
    console.log(["=== RT-1768 READ-DOWN EVIDENCE ===", ...evidence, "=== END RT-1768 READ-DOWN EVIDENCE ==="].join("\n"));
  }
  if (env) await stopPgEnv(env);
}, 60_000);

describe("RT-1768 — POS catalog snapshot page at 10k and 50k SKUs", () => {
  let seeded = 0;

  it.each(SCALES.map((s) => [s]))(
    "walks %i seeded SKUs and prints the page plan",
    async (scale) => {
      if (skipped()) return;
      const admin = env!.admin;
      const t0 = performance.now();
      await seedProducts(admin, seeded, scale);
      seeded = scale;
      const seedMs = performance.now() - t0;
      const seen = await counts(admin);

      const lines: string[] = [
        `--- scale=${scale} SKUs seed_ms=${seedMs.toFixed(0)} node=${process.version}`,
        `seed (counted in the database): ${JSON.stringify(seen)}`,
      ];
      const walks: Array<{ limit: number; run: Walk }> = [];
      for (const limit of [500, 1000]) {
        for (let i = 0; i < 3; i += 1) {
          const run = await walk(limit);
          walks.push({ limit, run });
          lines.push(
            `limit=${limit} run=${i + 1}${i === 0 ? " (cold)" : ""} pages=${run.pageMs.length} items=${run.productIds.length} ` +
              `total_ms=${run.totalMs.toFixed(1)} page_ms ${timingSummary(run.pageMs)}`,
          );
        }
      }
      const plan = await explainMidWalkPage();
      const captured = capture.plans[capture.plans.length - 1]!;
      lines.push(
        `--- EXPLAIN (ANALYZE, BUFFERS) of SNAPSHOT PAGE 3 (limit 500) at ${scale} SKUs, role=${captured.role} bypassrls=${captured.bypassRls}`,
        plan,
      );
      // Print (in afterAll) first: a failed assertion below must still leave the plan and timings behind.
      evidence.push(...lines);

      const ours = (ids: readonly string[]): number => ids.filter((id) => id.startsWith("0a000000-0000-7000-8000-1768")).length;
      for (const { run } of walks) expect(ours(run.productIds)).toBe(scale);
      expect(captured.bypassRls).toBe(false);
      expect(plan).toContain("tenant_products");
      expect(plan).toContain("catalog_change_log");
      expect(seen["change_log_rows"]).toBeGreaterThan(scale * 3);
    },
    900_000,
  );
});
