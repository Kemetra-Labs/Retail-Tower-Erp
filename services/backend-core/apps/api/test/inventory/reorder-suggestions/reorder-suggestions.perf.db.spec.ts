/**
 * RT-1840 — the scale check of `consoleListReorderSuggestions` on a synthetic tenant: 50,000 sales (100,000 lines) over
 * the 28-day window in two stores, 1,000 products, 4,000 stock movements, 1,000 voids, 1,000 returns and 2,000
 * lost-demand records, then `ANALYZE`. It walks the whole list through the real module on the NOBYPASSRLS `app_test`
 * role (RLS in force) three times (the first pass is cold) and prints the timings between `RT-1840 PERF EVIDENCE`
 * markers. No index was added for this read (no migration in RT-1840); the hard assertion is a generous bound, so a
 * loaded shared runner does not fail the lane while a plan regression (a scan per pair) still does.
 *
 * RTV-54: the explanation of the worst product, sold in every one of the 25,000 sales of a store since a count 60 days ago,
 * each with its stock movement, so every sale is checked.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { performance } from "node:perf_hooks";

import { Module, type INestApplication } from "@nestjs/common";
import request from "supertest";

import { ConsoleReorderSuggestionsModule } from "../../../src/inventory/reorder-suggestions/reorder-suggestions.module";
import { InventoryErpStockChangesModule } from "../../../src/erp-sync/erpnext-stock-import/inventory-erp-stock-changes.module";
import { InventoryPurchaseDatesModule } from "../../../src/purchasing/inventory-purchase-dates.module";
import { InventorySalesHistoryModule } from "../../../src/sales/inventory-sales-history.module";
import { InventoryStoreDirectoryModule } from "../../../src/stores/inventory-store-directory.module";
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../../_helpers/postgres-container";
import { STORE_A_X, STORE_A_Y, TENANT_A } from "../../catalog/__support__/isolation-harness";
import { seedConsoleCatalogFixture } from "../../catalog/console-catalog/__support__/console-catalog-fixture";
import { bootScopedApp, SES_OWNER_ALL } from "../../catalog/erpnext-reconciliation/__support__/read-store-scope";

const SALES = 50_000;
const PRODUCTS = 1_000;
/** A whole walk (every page) of the scope must stay under this, cold or warm. */
const WALK_BOUND_MS = 20_000;
/** One explanation must stay under this. */
const EXPLANATION_BOUND_MS = 5_000;
const ACTOR = "0a000000-0000-7000-8000-000001840e02";
const DEVICE = "0a000000-0000-7000-8000-000001840de2";

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let dockerSkipped = false;

@Module({ imports: [ConsoleReorderSuggestionsModule, InventoryStoreDirectoryModule, InventorySalesHistoryModule, InventoryPurchaseDatesModule, InventoryErpStockChangesModule] })
class ReorderPerfHarness {}

/** Product n (1-based) of the synthetic catalogue, as SQL over an integer expression. */
const productSql = (n: string): string => `('0a000000-0000-7000-8000-' || lpad(to_hex(1840000000 + ${n}), 12, '0'))::uuid`;

async function seedScale(): Promise<void> {
  const admin = env!.admin;
  await admin.query(`INSERT INTO users (id, email) VALUES ($1, 'rt1840-perf@example.test')`, [ACTOR]);
  await admin.query(`UPDATE stores SET created_at = now() - interval '100 days', timezone = 'UTC' WHERE tenant_id = $1`, [TENANT_A]);
  await admin.query(
    `INSERT INTO devices (id, tenant_id, store_id, label, token_hash) VALUES ($1, $2, $3, 'rt1840-perf', decode(md5('rt1840-perf'), 'hex'))`,
    [DEVICE, TENANT_A, STORE_A_X],
  );
  await admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, is_active, created_by, updated_by)
     SELECT ${productSql("g")}, $1, 'RT1840 perf ' || g, 'standard', true, $2, $2 FROM generate_series(1, $3::int) g`,
    [TENANT_A, ACTOR, PRODUCTS],
  );
  // Two movements per product per store.
  await admin.query(
    `INSERT INTO stock_movements (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, reason,
                                  occurred_at, created_by, stock_location_id, inventory_status)
     SELECT gen_random_uuid(), $1, s.id, 'inbound', (g % 50) + 1, 'ea', ${productSql("g")}, 'rt1840 perf', now(), $2,
            (SELECT id FROM stock_locations WHERE store_id = s.id AND kind = 'primary'), 'sellable'
       FROM generate_series(1, $3::int) g CROSS JOIN (VALUES ($4::uuid), ($5::uuid)) s(id) CROSS JOIN generate_series(1, 2)`,
    [TENANT_A, ACTOR, PRODUCTS, STORE_A_X, STORE_A_Y],
  );
  await admin.query(
    `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date, source_system,
                        external_id, payload_hash, created_by)
     SELECT ('0a000000-0000-7000-8001-' || lpad(to_hex(g), 12, '0'))::uuid, $1,
            CASE WHEN g % 2 = 0 THEN $2::uuid ELSE $3::uuid END, 'USD', 1, now(),
            (now() AT TIME ZONE 'UTC')::date - (1 + g % 28), 'rt1840-perf', 'perf-' || g, 'h', $4
       FROM generate_series(1, $5::int) g`,
    [TENANT_A, STORE_A_X, STORE_A_Y, ACTOR, SALES],
  );
  await admin.query(
    `INSERT INTO sale_lines (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount,
                             tax_amount, unit, tenant_product_ref)
     SELECT gen_random_uuid(), s.id, s.tenant_id, s.store_id, 'l', 1, 'USD', 1 + k, 1, 0, 'ea',
            ${productSql("(1 + (abs(hashtext(s.id::text || k)) % " + String(PRODUCTS) + "))")}
       FROM sales s CROSS JOIN generate_series(0, 1) k
      WHERE s.tenant_id = $1 AND s.source_system = 'rt1840-perf'`,
    [TENANT_A],
  );
  await admin.query(
    `INSERT INTO sale_voids (id, sale_id, tenant_id, store_id, business_date, source_system, external_id, payload_hash, created_by)
     SELECT gen_random_uuid(), s.id, s.tenant_id, s.store_id, s.business_date, 'rt1840-perf', 'void-' || s.external_id, 'h', $2
       FROM sales s WHERE s.tenant_id = $1 AND s.source_system = 'rt1840-perf' AND s.external_id LIKE '%00' AND s.external_id NOT LIKE '%000'`,
    [TENANT_A, ACTOR],
  );
  await admin.query(
    `WITH r AS (
       INSERT INTO sale_returns (id, sale_id, tenant_id, store_id, return_seq, business_date, currency_code, return_total,
                                 source_system, external_id, payload_hash, created_by)
       SELECT gen_random_uuid(), s.id, s.tenant_id, s.store_id, 1, s.business_date, 'USD', 1, 'rt1840-perf', 'ret-' || s.external_id, 'h', $2
         FROM sales s WHERE s.tenant_id = $1 AND s.source_system = 'rt1840-perf' AND s.external_id LIKE '%50' AND s.external_id NOT LIKE '%050'
       RETURNING id, sale_id, tenant_id, store_id)
     INSERT INTO sale_return_lines (id, return_id, sale_line_id, tenant_id, store_id, quantity, line_amount, returned_quantity_after)
     SELECT gen_random_uuid(), r.id, l.id, r.tenant_id, r.store_id, 1, 1, 1
       FROM r JOIN LATERAL (SELECT id FROM sale_lines WHERE sale_id = r.sale_id ORDER BY id LIMIT 1) l ON true`,
    [TENANT_A, ACTOR],
  );
  await admin.query(
    `INSERT INTO lost_demand_events (id, tenant_id, store_id, client_event_id, terminal_id, operator_id, reason, item_kind,
                                     product_id, business_day, captured_at)
     SELECT gen_random_uuid(), $1, $2, gen_random_uuid(), $3, $4, 'out_of_stock', 'product', ${productSql("(1 + g % 1000)")},
            (now() AT TIME ZONE 'UTC')::date - (1 + g % 28), now()
       FROM generate_series(1, 2000) g`,
    [TENANT_A, STORE_A_X, DEVICE, ACTOR],
  );
  await admin.query("ANALYZE");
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
      console.warn(`\n[RT-1840 reorder perf] Docker NOT AVAILABLE: ${msg}\n`);
      return;
    }
    throw new Error(`Container start failed: ${msg}`);
  }
  await seedScale();
  app = await bootScopedApp(env, ReorderPerfHarness, undefined, { authLookupPool: env.admin });
}, 600_000);

afterAll(async () => {
  if (app) await app.close();
  if (env) await stopPgEnv(env);
}, 60_000);

describe("RT-1840 consoleListReorderSuggestions at scale (50,000 sales)", () => {
  it("walks the whole list of two stores within the bound", async () => {
    if (dockerSkipped) return;
    const lines: string[] = [];
    const walks: number[] = [];
    let rowCount = 0;
    for (let pass = 1; pass <= 3; pass += 1) {
      const started = performance.now();
      const pageMs: number[] = [];
      let cursor: string | null = null;
      rowCount = 0;
      do {
        const t0 = performance.now();
        const query: string = `?limit=100${cursor === null ? "" : `&cursor=${cursor}`}`;
        const res = await request(app!.getHttpServer()).get(`/api/v1/inventory/reorder-suggestions${query}`).set("x-test-session", SES_OWNER_ALL);
        expect(res.status).toBe(200);
        pageMs.push(performance.now() - t0);
        const body = res.body as { rows: unknown[]; nextCursor: string | null };
        rowCount += body.rows.length;
        cursor = body.nextCursor;
      } while (cursor !== null);
      const total = performance.now() - started;
      walks.push(total);
      const sorted = [...pageMs].sort((x, y) => x - y);
      lines.push(
        `pass=${pass} pages=${pageMs.length} rows=${rowCount} total_ms=${total.toFixed(0)} ` +
          `page_median_ms=${sorted[Math.floor(sorted.length / 2)]!.toFixed(0)} page_max_ms=${sorted.at(-1)!.toFixed(0)}`,
      );
    }
    // eslint-disable-next-line no-console
    console.log(`RT-1840 PERF EVIDENCE BEGIN\nsales=${SALES} products=${PRODUCTS} stores=2\n${lines.join("\n")}\nRT-1840 PERF EVIDENCE END`);
    expect(rowCount).toBeGreaterThanOrEqual(2 * PRODUCTS);
    for (const ms of walks) expect(ms).toBeLessThan(WALK_BOUND_MS);
  }, 300_000);

  it("explains the busiest product within the bound (RTV-54)", async () => {
    if (dockerSkipped) return;
    const admin = env!.admin;
    const busy = "0a000000-0000-7000-8000-00000000b054";
    await admin.query(
      `INSERT INTO tenant_products (id, tenant_id, name, tax_category, is_active, created_by, updated_by)
       VALUES ($1, $2, 'RTV-54 busy', 'standard', true, $3, $3)`,
      [busy, TENANT_A, ACTOR],
    );
    await admin.query(
      `INSERT INTO tenant_inventory_settings (tenant_id, updated_by, sale_effects_activated_at, sale_effects_activated_by)
       VALUES ($1, $2, now() - interval '90 days', $2)
       ON CONFLICT (tenant_id) DO UPDATE SET sale_effects_activated_at = EXCLUDED.sale_effects_activated_at,
                                            sale_effects_activated_by = EXCLUDED.sale_effects_activated_by`,
      [TENANT_A, ACTOR],
    );
    await admin.query(
      `INSERT INTO stock_movements (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, reason,
                                    occurred_at, received_at, created_by, inventory_status, stock_location_id)
       VALUES (gen_random_uuid(), $1, $2, 'inbound', 100000, 'ea', $3, 'rtv54', now() - interval '70 days', now() - interval '70 days', $4, 'sellable',
               (SELECT id FROM stock_locations WHERE store_id = $2::uuid AND kind = 'primary'))`,
      [TENANT_A, STORE_A_X, busy, ACTOR],
    );
    await admin.query(
      `INSERT INTO stock_counts (tenant_id, store_id, tenant_product_ref, counted_quantity, derived_on_hand_at_count, stocking_unit,
                                 counted_at, created_by, created_at)
       VALUES ($1, $2, $3, 100000, 100000, 'ea', now() - interval '60 days', $4, now() - interval '60 days')`,
      [TENANT_A, STORE_A_X, busy, ACTOR],
    );
    await admin.query(
      `WITH l AS (
         INSERT INTO sale_lines (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount,
                                 tax_amount, unit, tenant_product_ref)
         SELECT gen_random_uuid(), s.id, s.tenant_id, s.store_id, 'l', 1, 'USD', 1, 1, 0, 'ea', $3
           FROM sales s WHERE s.tenant_id = $1 AND s.store_id = $2 AND s.source_system = 'rt1840-perf'
         RETURNING id, sale_id)
       INSERT INTO stock_movements (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, reason,
                                    occurred_at, created_by, inventory_status, stock_location_id, event_type, event_ref_id, sale_line_id)
       SELECT gen_random_uuid(), $1, $2, 'outbound', -1, 'ea', $3, 'rtv54', now(), $4, 'sellable',
              (SELECT id FROM stock_locations WHERE store_id = $2::uuid AND kind = 'primary'), 'sale', l.sale_id, l.id FROM l`,
      [TENANT_A, STORE_A_X, busy, ACTOR],
    );
    await admin.query("ANALYZE");
    const times: number[] = [];
    for (let pass = 1; pass <= 3; pass += 1) {
      const t0 = performance.now();
      const res = await request(app!.getHttpServer())
        .get(`/api/v1/inventory/reorder-suggestions/explanation?store_id=${STORE_A_X}&product_id=${busy}`)
        .set("x-test-session", SES_OWNER_ALL);
      times.push(performance.now() - t0);
      expect(res.status).toBe(200);
      // Only the few voided sales of the seed lack their movement.
      expect((res.body as { stock: { reason: string } }).stock.reason).toBe("sales_missing_from_stock");
    }
    // eslint-disable-next-line no-console
    console.log(`RTV-54 PERF EVIDENCE sales_of_product=${SALES / 2} ms=${times.map((t) => t.toFixed(0)).join(",")}`);
    for (const ms of times) expect(ms).toBeLessThan(EXPLANATION_BOUND_MS);
  }, 300_000);
});
