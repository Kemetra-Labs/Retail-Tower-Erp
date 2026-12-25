/**
 * RTV-143 — the scale check of `consoleListNotSellingStock` on a synthetic tenant: 50,000 sales (100,000 lines) over the
 * 60-day window in two stores, 1,000 products of which half sell, 104,000 stock movements (two old arrivals per product
 * and store, and one per sale line), 1,000 voids and returns and 2,000 lost-demand records, every product counted, then
 * `ANALYZE`. It walks the whole list through the real module on the NOBYPASSRLS `app_test` role (RLS in force) three
 * times (the first pass is cold) and prints the timings between `RTV-143 PERF EVIDENCE` markers. No index was added for
 * this read (no migration in RTV-143); the hard assertion is a generous bound, so a loaded shared runner does not fail
 * the lane while a plan regression (a scan per pair) still does.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { performance } from "node:perf_hooks";

import { Module, type INestApplication } from "@nestjs/common";
import request from "supertest";

import { InventoryErpStockGapsModule } from "../../../src/erp-sync/inventory-erp-stock-gaps.module";
import { ConsoleNotSellingModule } from "../../../src/inventory/not-selling/not-selling.module";
import { InventoryPurchaseDatesModule } from "../../../src/purchasing/inventory-purchase-dates.module";
import { InventoryOpenQuarantineModule } from "../../../src/sales/inventory-open-quarantine.module";
import { InventorySalesHistoryModule } from "../../../src/sales/inventory-sales-history.module";
import { InventoryStoreDirectoryModule } from "../../../src/stores/inventory-store-directory.module";
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../../_helpers/postgres-container";
import { STORE_A_X, STORE_A_Y, TENANT_A } from "../../catalog/__support__/isolation-harness";
import { seedConsoleCatalogFixture } from "../../catalog/console-catalog/__support__/console-catalog-fixture";
import { bootScopedApp, SES_OWNER_ALL } from "../../catalog/erpnext-reconciliation/__support__/read-store-scope";

const SALES = 50_000;
const PRODUCTS = 1_000;
/** Products 1..SELLING sell; the rest hold stock and never do. */
const SELLING = 500;
/** A whole walk (every page) of the scope must stay under this, cold or warm. */
const WALK_BOUND_MS = 20_000;
const ACTOR = "0a000000-0000-7000-8000-000001430e02";
const DEVICE = "0a000000-0000-7000-8000-000001430de2";

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let dockerSkipped = false;

@Module({
  imports: [
    ConsoleNotSellingModule,
    InventoryStoreDirectoryModule,
    InventorySalesHistoryModule,
    InventoryOpenQuarantineModule,
    InventoryErpStockGapsModule,
    InventoryPurchaseDatesModule,
  ],
})
class NotSellingPerfHarness {}

/** Product n (1-based) of the synthetic catalogue, as SQL over an integer expression. */
const productSql = (n: string): string => `('0a000000-0000-7000-8000-' || lpad(to_hex(1430000000 + ${n}), 12, '0'))::uuid`;

async function seedStock(): Promise<void> {
  const admin = env!.admin;
  await admin.query(`INSERT INTO users (id, email) VALUES ($1, 'rtv143-perf@example.test')`, [ACTOR]);
  await admin.query(`UPDATE stores SET created_at = now() - interval '200 days', timezone = 'UTC' WHERE tenant_id = $1`, [TENANT_A]);
  await admin.query(
    `INSERT INTO devices (id, tenant_id, store_id, label, token_hash) VALUES ($1, $2, $3, 'rtv143-perf', decode(md5('rtv143-perf'), 'hex'))`,
    [DEVICE, TENANT_A, STORE_A_X],
  );
  await admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, is_active, created_by, updated_by)
     SELECT ${productSql("g")}, $1, 'RTV143 perf ' || g, 'standard', true, $2, $2 FROM generate_series(1, $3::int) g`,
    [TENANT_A, ACTOR, PRODUCTS],
  );
  // Two supplier receipts per product per store, 100 days ago; enough stock for what is sold below.
  await admin.query(
    `INSERT INTO stock_movements (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, reason,
                                  occurred_at, received_at, created_at, created_by, event_type, event_ref_id,
                                  stock_location_id, inventory_status)
     SELECT gen_random_uuid(), $1, s.id, 'inbound', 500 + (g % 50), 'ea', ${productSql("g")}, 'rtv143 perf',
            now() - interval '100 days', now() - interval '100 days', now() - interval '100 days', $2, 'purchase_receipt',
            gen_random_uuid(), (SELECT id FROM stock_locations WHERE store_id = s.id AND kind = 'primary'), 'sellable'
       FROM generate_series(1, $3::int) g CROSS JOIN (VALUES ($4::uuid), ($5::uuid)) s(id) CROSS JOIN generate_series(1, 2)`,
    [TENANT_A, ACTOR, PRODUCTS, STORE_A_X, STORE_A_Y],
  );
}

async function seedSales(): Promise<void> {
  const admin = env!.admin;
  await admin.query(
    `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, received_at, business_date,
                        source_system, external_id, payload_hash, created_by)
     SELECT ('0a000000-0000-7000-8001-' || lpad(to_hex(g), 12, '0'))::uuid, $1,
            CASE WHEN g % 2 = 0 THEN $2::uuid ELSE $3::uuid END, 'USD', 1,
            now() - make_interval(days => 1 + g % 60), now() - make_interval(days => 1 + g % 60),
            (now() AT TIME ZONE 'UTC')::date - (1 + g % 60), 'rtv143-perf', 'perf-' || g, 'h', $4
       FROM generate_series(1, $5::int) g`,
    [TENANT_A, STORE_A_X, STORE_A_Y, ACTOR, SALES],
  );
  await admin.query(
    `INSERT INTO sale_lines (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount,
                             tax_amount, unit, tenant_product_ref)
     SELECT gen_random_uuid(), s.id, s.tenant_id, s.store_id, 'l', 1, 'USD', 1 + k, 1, 0, 'ea',
            ${productSql(`(1 + (abs(hashtext(s.id::text || k)) % ${SELLING}))`)}
       FROM sales s CROSS JOIN generate_series(0, 1) k
      WHERE s.tenant_id = $1 AND s.source_system = 'rtv143-perf'`,
    [TENANT_A],
  );
  await admin.query(
    `INSERT INTO stock_movements (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, occurred_at,
                                  received_at, created_at, created_by, event_type, event_ref_id, sale_line_id,
                                  stock_location_id, inventory_status)
     SELECT gen_random_uuid(), l.tenant_id, l.store_id, 'outbound', -l.quantity, 'ea', l.tenant_product_ref, s.occurred_at,
            s.received_at, s.received_at, $1, 'sale', s.id, l.id, k.id, 'sellable'
       FROM sale_lines l
       JOIN sales s ON s.id = l.sale_id AND s.source_system = 'rtv143-perf'
       JOIN stock_locations k ON k.store_id = l.store_id AND k.kind = 'primary'`,
    [ACTOR],
  );
  await admin.query(
    `INSERT INTO sale_voids (id, sale_id, tenant_id, store_id, business_date, source_system, external_id, payload_hash, created_by)
     SELECT gen_random_uuid(), s.id, s.tenant_id, s.store_id, s.business_date, 'rtv143-perf', 'void-' || s.external_id, 'h', $2
       FROM sales s WHERE s.tenant_id = $1 AND s.source_system = 'rtv143-perf' AND s.external_id LIKE '%00' AND s.external_id NOT LIKE '%000'`,
    [TENANT_A, ACTOR],
  );
  await admin.query(
    `WITH r AS (
       INSERT INTO sale_returns (id, sale_id, tenant_id, store_id, return_seq, business_date, currency_code, return_total,
                                 source_system, external_id, payload_hash, created_by)
       SELECT gen_random_uuid(), s.id, s.tenant_id, s.store_id, 1, s.business_date, 'USD', 1, 'rtv143-perf', 'ret-' || s.external_id, 'h', $2
         FROM sales s WHERE s.tenant_id = $1 AND s.source_system = 'rtv143-perf' AND s.external_id LIKE '%50' AND s.external_id NOT LIKE '%050'
       RETURNING id, sale_id, tenant_id, store_id)
     INSERT INTO sale_return_lines (id, return_id, sale_line_id, tenant_id, store_id, quantity, line_amount, returned_quantity_after)
     SELECT gen_random_uuid(), r.id, l.id, r.tenant_id, r.store_id, 1, 1, 1
       FROM r JOIN LATERAL (SELECT id FROM sale_lines WHERE sale_id = r.sale_id ORDER BY id LIMIT 1) l ON true`,
    [TENANT_A, ACTOR],
  );
  await admin.query(
    `INSERT INTO lost_demand_events (id, tenant_id, store_id, client_event_id, terminal_id, operator_id, reason, item_kind,
                                     product_id, business_day, captured_at)
     SELECT gen_random_uuid(), $1, $2, gen_random_uuid(), $3, $4, 'out_of_stock', 'product', ${productSql(`(1 + g % ${PRODUCTS})`)},
            (now() AT TIME ZONE 'UTC')::date - (1 + g % 60), now()
       FROM generate_series(1, 2000) g`,
    [TENANT_A, STORE_A_X, DEVICE, ACTOR],
  );
}

/** Every product counted 61 days ago, before the window: a not-selling figure is trusted, the costliest answer. */
async function seedCounts(): Promise<void> {
  await env!.admin.query(
    `INSERT INTO stock_counts (id, tenant_id, store_id, tenant_product_ref, counted_quantity, derived_on_hand_at_count, stocking_unit,
                               counted_at, created_at, created_by)
     SELECT gen_random_uuid(), m.tenant_id, m.store_id, m.tenant_product_ref, sum(m.quantity), sum(m.quantity), 'ea',
            now() - interval '61 days', now() - interval '61 days', $1
       FROM stock_movements m
      WHERE m.reason = 'rtv143 perf'
      GROUP BY m.tenant_id, m.store_id, m.tenant_product_ref`,
    [ACTOR],
  );
  await env!.admin.query("ANALYZE");
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
    await applyAllUpAndCreateAppRole(env);
    await seedConsoleCatalogFixture(env);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      dockerSkipped = true;
      // eslint-disable-next-line no-console
      console.warn(`\n[RTV-143 not-selling perf] Docker NOT AVAILABLE: ${msg}\n`);
      return;
    }
    throw new Error(`Container start failed: ${msg}`);
  }
  await seedStock();
  await seedSales();
  await seedCounts();
  app = await bootScopedApp(env, NotSellingPerfHarness, undefined, { authLookupPool: env.admin });
}, 600_000);

afterAll(async () => {
  if (app) await app.close();
  if (env) await stopPgEnv(env);
}, 60_000);

interface PerfRow {
  readonly productId: string;
  readonly storeId: string;
  readonly trust: { readonly state: string };
}

describe("RTV-143 consoleListNotSellingStock at scale (50,000 sales)", () => {
  it("walks the whole list of two stores within the bound", async () => {
    if (dockerSkipped) return;
    const lines: string[] = [];
    let rows: PerfRow[] = [];
    for (let pass = 1; pass <= 3; pass += 1) {
      const started = performance.now();
      const pageMs: number[] = [];
      let cursor: string | null = null;
      rows = [];
      do {
        const t0 = performance.now();
        const query: string = `?limit=100${cursor === null ? "" : `&cursor=${cursor}`}`;
        const res = await request(app!.getHttpServer()).get(`/api/v1/inventory/not-selling${query}`).set("x-test-session", SES_OWNER_ALL);
        expect(res.status).toBe(200);
        pageMs.push(performance.now() - t0);
        const body = res.body as { rows: PerfRow[]; nextCursor: string | null };
        rows.push(...body.rows);
        cursor = body.nextCursor;
      } while (cursor !== null);
      const total = performance.now() - started;
      expect(total).toBeLessThan(WALK_BOUND_MS);
      const sorted = [...pageMs].sort((x, y) => x - y);
      lines.push(
        `pass=${pass} pages=${pageMs.length} rows=${rows.length} total_ms=${total.toFixed(0)} first_page_ms=${pageMs[0]!.toFixed(0)} ` +
          `page_median_ms=${sorted[Math.floor(sorted.length / 2)]!.toFixed(0)} page_max_ms=${sorted.at(-1)!.toFixed(0)}`,
      );
    }
    // eslint-disable-next-line no-console
    console.log(`RTV-143 PERF EVIDENCE BEGIN\nsales=${SALES} products=${PRODUCTS} stores=2\n${lines.join("\n")}\nRTV-143 PERF EVIDENCE END`);
    // The half that never sold, at both stores, each row once and each trusted.
    expect(new Set(rows.map((r) => `${r.productId}@${r.storeId}`)).size).toBe(rows.length);
    expect(rows.length).toBe(2 * (PRODUCTS - SELLING));
    expect(rows.every((r) => r.trust.state === "trusted")).toBe(true);
  }, 300_000);
});
