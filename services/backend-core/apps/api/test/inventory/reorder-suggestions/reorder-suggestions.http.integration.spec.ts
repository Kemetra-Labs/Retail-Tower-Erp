/**
 * RT-1840 — the console reorder suggestions (`inventory/reorder-suggestions.yaml`, `consoleListReorderSuggestions`) over
 * HTTP against real Postgres (Testcontainers, every migration, the NOBYPASSRLS `app_test` pool) and the real module
 * graph (`SessionOnlyAdminGuard`, `TenantContextGuard`, `RolesGuard`, `MembershipRepository`, the two inverted ports'
 * real implementations). Only cookie authentication is faked: a header names the session; without it the real guard
 * decides, so a bearer is 401.
 *
 * Dataset (tenant A; live stores X in Africa/Cairo and Y in UTC, created 100 days ago; S_NEW in Asia/Riyadh, created at its local
 * midnight 10 days ago; S_DELETED soft-deleted). `D(k)` is the store-local day k days before today; the window is
 * D(28)..D(1). Target 14 unless stated.
 *
 *   P1@X  hand example 1: 28 sold D3 + 28 sold D10 = 56 → velocity 2.0; on hand 10; 4 in transit (Y → X) → cover 5.0,
 *         suggested ceil(28) − 10 − 4 = 14
 *   P2@X  hand example 2: 0 sold in the window (a sale TODAY and one at D29 are outside it), on hand 3 → no_recent_sales,
 *         suggested 0
 *   P3@X  hand example 3: 28 sold D7, on hand 0 (+5 −5), 9 product lost-demand records in the window (+1 at D30 and a
 *         barcode record, not counted) → velocity 1.0, velocityMayUnderstate, asked 9, suggested 14
 *   P4@X  hand example 4: on hand −2, 5 sold → unknown, suggested null
 *   P5@X  a voided sale of 10 excluded; 14 sold → velocity 0.5; on hand 100 → cover 200.0, suggested 0
 *   P6@X  30 sold D6, 2 returned D2 → 28 → velocity 1.0; on hand 7 → cover 7.0, suggested 7
 *   P7@X  10 ea + 4 of the till's `unit` (RTV-107) + one line of 3 box → 14 counted, 1 mismatch line; on hand 20 ea → cover 40.0, suggested 0
 *   P8@S_NEW short history: 10 sold D5 (and 6 at D15, before the store existed) → 10 covered days, velocity 1.0;
 *         on hand 1 → cover 1.0, suggested 13
 *   P1@Y  7 sold D1; on hand 10 − 4 dispatched = 6 → velocity 0.25, cover 24.0, suggested 0
 *   P9    no sale and no stock → absent; P10 inactive product with stock and sales → absent; P11 unavailable at X (store
 *         override off) with stock → absent; PB tenant B → never visible.
 *
 *   P12@X 28 sold D3, on hand 3 → cover 3.0 by its recorded figures; the only product never counted (RTV-61) → unknown, no
 *         cover, no suggestion, and still in the place of 3.0
 *
 * Every other product was counted at the end of the seed, so its figure is trusted and the arithmetic shows.
 *
 * Owner order: by recorded cover (P3@X 0.0, P8@S_NEW 1.0, P12@X 3.0, P1@X 5.0, P6@X 7.0, P1@Y 24.0, P7@X 40.0, P5@X 200.0), then
 * no_recent_sales (the shared fixture's PRODUCT_A_ACTIVE@X, then P2@X), then unknown (P4@X).
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { Module, type INestApplication } from "@nestjs/common";
import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import request from "supertest";

import { InventoryErpStockGapsModule } from "../../../src/erp-sync/inventory-erp-stock-gaps.module";
import { InventoryPurchaseDatesModule } from "../../../src/purchasing/inventory-purchase-dates.module";
import { ConsoleReorderSuggestionsModule } from "../../../src/inventory/reorder-suggestions/reorder-suggestions.module";
import { InventoryOpenQuarantineModule } from "../../../src/sales/inventory-open-quarantine.module";
import { InventorySalesHistoryModule } from "../../../src/sales/inventory-sales-history.module";
import { InventoryStoreDirectoryModule } from "../../../src/stores/inventory-store-directory.module";
import { allContracts, contractDocument } from "../../_helpers/openapi-contract";
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../../_helpers/postgres-container";
import { PRODUCT_A_ACTIVE, STORE_A_X, STORE_A_Y, STORE_B_X, TENANT_A, TENANT_B } from "../../catalog/__support__/isolation-harness";
import { seedConsoleCatalogFixture } from "../../catalog/console-catalog/__support__/console-catalog-fixture";
import {
  bootScopedApp,
  NON_EXISTENT,
  S_DELETED,
  SES_ADMIN_SPEC,
  SES_OWNER_ALL,
} from "../../catalog/erpnext-reconciliation/__support__/read-store-scope";
import {
  DASHBOARD_TOKEN,
  SES_ADMIN_EMPTY,
  SES_MANAGER,
  SES_MANAGER_ACTIVE,
  SES_STAFF,
} from "../../console-sales/__support__/console-sales-fixture";

type StoreId = string;
type ProductId = string;

const PATH = "/api/v1/inventory/reorder-suggestions";
const CONTRACT_ID = "reorder-suggestions";
const NOT_FOUND = { code: "not_found", message: "Not Found" };

const a = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const b = (tag: string): string => `0b000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const ACTOR = a("1840e01");
const DEVICE_X = a("1840de01");
/** A young store of tenant A in another time zone; sorts after STORE_A_X and STORE_A_Y. */
const S_NEW = a("1840a5a9");
const RIYADH = "Asia/Riyadh";
const CAIRO = "Africa/Cairo";
/** Each store's time zone, set by the seed: three zones, so a store-local day is never taken for a UTC one. */
const TZ: Readonly<Record<string, string>> = { [STORE_A_X]: CAIRO, [STORE_A_Y]: "UTC", [S_NEW]: RIYADH, [STORE_B_X]: "UTC" };
const tzOf = (storeId: string): string => TZ[storeId] ?? "UTC";

const P1 = a("18400001");
const P2 = a("18400002");
const P3 = a("18400003");
const P4 = a("18400004");
const P5 = a("18400005");
const P6 = a("18400006");
const P7 = a("18400007");
const P8 = a("18400008");
const P9 = a("18400009");
const P10 = a("1840000a");
const P11 = a("1840000b");
const P12 = a("1840000c");
const PB = b("18400b01");

interface Row {
  storeId: string;
  storeName: string;
  storeStatus: "active" | "inactive";
  productId: string;
  productName: string;
  stockingUnit: string | null;
  sellableOnHand: string | null;
  inboundInTransit: string;
  onOrder: string;
  reorderLevel: string | null;
  unitsSold: string;
  unitMismatchLines: number;
  window: { from: string; to: string };
  coveredDays: number;
  shortHistory: boolean;
  velocityPerDay: string;
  coverState: "ok" | "no_recent_sales" | "unknown";
  daysOfCover: string | null;
  askedButUnavailable: { events: number; quantityRequested: number };
  velocityMayUnderstate: boolean;
  suggestedQuantity: string | null;
  trust: { state: string; reason: string | null; salesLowerStock: boolean; lastCountedAt: string | null };
}
interface List {
  rows: Row[];
  nextCursor: string | null;
  asOf: string;
  targetCoverDays: number;
  leadTimeDays: number;
  demandChangePercent: number;
  window: { from: string; to: string };
  completeness: string;
  gaps: string[];
  salesLowerStock: boolean;
}

/** The owner's full list in contract order: [product, store]. */
const OWNER_ORDER: ReadonlyArray<readonly [ProductId, StoreId]> = [
  [P3, STORE_A_X],
  [P8, S_NEW],
  [P12, STORE_A_X],
  [P1, STORE_A_X],
  [P6, STORE_A_X],
  [P1, STORE_A_Y],
  [P7, STORE_A_X],
  [P5, STORE_A_X],
  // The shared catalogue fixture's active product holds stock at X and has no sale: no_recent_sales, before P2 by id.
  [PRODUCT_A_ACTIVE, STORE_A_X],
  [P2, STORE_A_X],
  [P4, STORE_A_X],
];
const NEVER_LISTED = new Set([P9, P10, P11, PB]);

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let dockerSkipped = false;
let seq = 0;

const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
let listSchema: ValidateFunction;
let errorSchema: ValidateFunction;

const next = (prefix: (tag: string) => string, kind: string): string => {
  seq += 1;
  return prefix(`1840${kind}${seq.toString(16).padStart(4, "0")}`);
};
/** `D(k)` of a store's time zone, as SQL. */
const day = (tz: string, k: number): string => `((now() AT TIME ZONE '${tz}')::date - ${k})`;

async function product(id: ProductId, opts: { tenantId?: string; active?: boolean } = {}): Promise<void> {
  await env!.admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, is_active, created_by, updated_by)
     VALUES ($1, $2, $3, 'standard', $4, $5, $5)`,
    [id, opts.tenantId ?? TENANT_A, `RT1840 ${id.slice(-4)}`, opts.active ?? true, ACTOR],
  );
}

async function move(
  storeId: StoreId,
  productId: ProductId,
  quantity: string,
  opts: { tenantId?: string; unit?: string } = {},
): Promise<string> {
  const tenantId = opts.tenantId ?? TENANT_A;
  const id = next(tenantId === TENANT_A ? a : b, "d");
  await env!.admin.query(
    `INSERT INTO stock_movements
       (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, reason,
        occurred_at, created_by, stock_location_id, inventory_status)
     VALUES ($1, $2, $3, $4, $5::numeric, $6, $7, 'rt1840 seed', now(), $8,
             (SELECT id FROM stock_locations WHERE store_id = $3::uuid AND kind = 'primary'), 'sellable')`,
    [id, tenantId, storeId, quantity.startsWith("-") ? "adjustment" : "inbound", quantity, opts.unit ?? "ea", productId, ACTOR],
  );
  return id;
}

interface LineSpec {
  readonly product: ProductId | null;
  readonly quantity: string;
  readonly unit?: string;
}

/** One sale with `lines` at `D(daysAgo)` of the store's zone; returns the line ids in order. */
async function sale(
  storeId: StoreId,
  daysAgo: number,
  lines: readonly LineSpec[],
  opts: { tenantId?: string; voided?: boolean } = {},
): Promise<string[]> {
  const tenantId = opts.tenantId ?? TENANT_A;
  const id = next(tenantId === TENANT_A ? a : b, "5");
  const tz = tzOf(storeId);
  await env!.admin.query(
    `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date,
                        source_system, external_id, payload_hash, created_by)
     VALUES ($1, $2, $3, 'USD', 1.0000, now(), ${day(tz, daysAgo)}, 'rt1840-pos', $5, 'h', $4)`,
    [id, tenantId, storeId, ACTOR, `sale-${id}`],
  );
  const ids: string[] = [];
  for (const line of lines) {
    const lineId = next(tenantId === TENANT_A ? a : b, "1");
    await env!.admin.query(
      `INSERT INTO sale_lines (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity,
                               line_amount, tax_amount, unit, tenant_product_ref)
       VALUES ($1, $2, $3, $4, 'line', 1.0000, 'USD', $5::numeric, 1.0000, 0.0000, $6, $7)`,
      [lineId, id, tenantId, storeId, line.quantity, line.unit ?? "ea", line.product],
    );
    ids.push(lineId);
  }
  if (opts.voided === true) {
    await env!.admin.query(
      `INSERT INTO sale_voids (id, sale_id, tenant_id, store_id, business_date, source_system, external_id, payload_hash, created_by)
       VALUES ($1, $2, $3, $4, ${day(tz, daysAgo)}, 'rt1840-pos', $6, 'h', $5)`,
      [next(a, "7"), id, tenantId, storeId, ACTOR, `void-${id}`],
    );
  }
  return ids;
}

/** A return of `quantity` of `lineId` (of `saleLineSale`) at `D(daysAgo)`. */
async function giveBack(storeId: StoreId, lineId: string, quantity: string, daysAgo: number): Promise<void> {
  const returnId = next(a, "9");
  await env!.admin.query(
    `INSERT INTO sale_returns (id, sale_id, tenant_id, store_id, return_seq, business_date, currency_code, return_total,
                               source_system, external_id, payload_hash, created_by)
     SELECT $1, l.sale_id, l.tenant_id, l.store_id, 1, ${day(tzOf(storeId), daysAgo)}, 'USD', 1.0000, 'rt1840-pos', $4, 'h', $3
       FROM sale_lines l WHERE l.id = $2`,
    [returnId, lineId, ACTOR, `return-${returnId}`],
  );
  await env!.admin.query(
    `INSERT INTO sale_return_lines (id, return_id, sale_line_id, tenant_id, store_id, quantity, line_amount, returned_quantity_after)
     VALUES ($1, $2, $3, $4, $5, $6::numeric, 1.0000, $6::numeric)`,
    [next(a, "a"), returnId, lineId, TENANT_A, storeId, quantity],
  );
}

async function lostDemand(storeId: StoreId, productId: ProductId | null, daysAgo: number, count: number): Promise<void> {
  await env!.admin.query(
    `INSERT INTO lost_demand_events
       (id, tenant_id, store_id, client_event_id, terminal_id, operator_id, reason, item_kind, product_id, barcode,
        business_day, captured_at)
     SELECT gen_random_uuid(), $1, $2, gen_random_uuid(), $3, $4, 'out_of_stock',
            CASE WHEN $5::uuid IS NULL THEN 'barcode' ELSE 'product' END, $5::uuid,
            CASE WHEN $5::uuid IS NULL THEN 'b' || g END, ${day(tzOf(storeId), daysAgo)}, now()
       FROM generate_series(1, $6::int) AS g`,
    [TENANT_A, storeId, DEVICE_X, ACTOR, productId, count],
  );
}

/** An in-transit shipment Transfer of `quantity` of `productId` from `from` to `to` (dispatched, nothing received). */
async function inTransit(from: StoreId, to: StoreId, productId: ProductId, quantity: string): Promise<void> {
  const movement = await move(from, productId, `-${quantity}`);
  const transfer = next(a, "c");
  await env!.admin.query(
    `INSERT INTO shipment_transfers (id, tenant_id, source_store_id, destination_store_id, state, created_by,
                                     approved_by, approved_at, reservation_expires_at, dispatched_by, dispatched_at)
     VALUES ($1, $2, $3, $4, 'in_transit', $5, $5, now(), now() + interval '1 day', $5, now())`,
    [transfer, TENANT_A, from, to, ACTOR],
  );
  await env!.admin.query(
    `INSERT INTO shipment_transfer_lines (id, tenant_id, transfer_id, line_seq, tenant_product_ref, stocking_unit,
                                          quantity, dispatched_quantity, dispatch_movement_id)
     VALUES ($1, $2, $3, 1, $4, 'ea', $5::numeric, $5::numeric, $6)`,
    [next(a, "f"), TENANT_A, transfer, productId, quantity, movement],
  );
}

/** An immediate count of the product at every store that holds it, now, of exactly what is recorded: its figure is trusted. */
async function countAsRecorded(productId: ProductId): Promise<void> {
  await env!.admin.query(
    `INSERT INTO stock_counts (id, tenant_id, store_id, tenant_product_ref, counted_quantity, derived_on_hand_at_count, stocking_unit,
                               counted_at, created_at, created_by)
     SELECT gen_random_uuid(), m.tenant_id, m.store_id, m.tenant_product_ref, GREATEST(sum(m.quantity), 0), sum(m.quantity),
            min(m.stocking_unit), now(), now(), $3
       FROM stock_movements m
      WHERE m.tenant_id = $1 AND m.tenant_product_ref = $2
      GROUP BY m.tenant_id, m.store_id, m.tenant_product_ref`,
    [TENANT_A, productId, ACTOR],
  );
}

async function seedReorder(): Promise<void> {
  const admin = env!.admin;
  await admin.query(`INSERT INTO users (id, email) VALUES ($1, 'rt1840-actor@example.test')`, [ACTOR]);
  await admin.query(`UPDATE stores SET created_at = now() - interval '100 days', timezone = 'UTC' WHERE tenant_id IN ($1, $2)`, [
    TENANT_A,
    TENANT_B,
  ]);
  await admin.query(`UPDATE stores SET timezone = $2 WHERE id = $1`, [STORE_A_X, CAIRO]);
  await admin.query(
    `INSERT INTO stores (id, tenant_id, code, name, timezone, created_at)
     VALUES ($1, $2, 'rt1840-new', 'RT-1840 New', $3, (${day(RIYADH, 10)})::timestamp AT TIME ZONE $3)`,
    [S_NEW, TENANT_A, RIYADH],
  );
  await admin.query(
    `INSERT INTO devices (id, tenant_id, store_id, label, token_hash) VALUES ($1, $2, $3, 'rt1840-x', decode(md5('rt1840-x'), 'hex'))`,
    [DEVICE_X, TENANT_A, STORE_A_X],
  );
  for (const id of [P1, P2, P3, P4, P5, P6, P7, P8, P9, P11, P12]) await product(id);
  await product(P10, { active: false });
  await product(PB, { tenantId: TENANT_B });

  // 1. P1@X: 56 sold, 10 on hand, 4 in transit from Y. P1@Y: 10 − 4 dispatched, 7 sold yesterday.
  await sale(STORE_A_X, 3, [{ product: P1, quantity: "28" }]);
  await sale(STORE_A_X, 10, [{ product: P1, quantity: "28" }]);
  await move(STORE_A_X, P1, "10");
  await move(STORE_A_Y, P1, "10");
  await inTransit(STORE_A_Y, STORE_A_X, P1, "4");
  await sale(STORE_A_Y, 1, [{ product: P1, quantity: "7" }]);

  // 2. P2@X: nothing sold inside the window; 3 on hand.
  await sale(STORE_A_X, 0, [{ product: P2, quantity: "50" }]);
  await sale(STORE_A_X, 29, [{ product: P2, quantity: "50" }]);
  await move(STORE_A_X, P2, "3");

  // 3. P3@X: 28 sold, empty shelf, 9 product lost-demand records in the window.
  await sale(STORE_A_X, 7, [{ product: P3, quantity: "28" }]);
  await move(STORE_A_X, P3, "5");
  await move(STORE_A_X, P3, "-5");
  await lostDemand(STORE_A_X, P3, 4, 5);
  await lostDemand(STORE_A_X, P3, 12, 4);
  await lostDemand(STORE_A_X, P3, 30, 1);
  await lostDemand(STORE_A_X, null, 4, 2);

  // 4. P4@X: negative on hand.
  await sale(STORE_A_X, 2, [{ product: P4, quantity: "5" }]);
  await move(STORE_A_X, P4, "-2");

  // P5@X: a voided sale is excluded.
  await sale(STORE_A_X, 4, [{ product: P5, quantity: "10" }], { voided: true });
  await sale(STORE_A_X, 4, [{ product: P5, quantity: "14" }, { product: null, quantity: "99" }]);
  await move(STORE_A_X, P5, "100");

  // P6@X: a return is netted.
  const [p6Line] = await sale(STORE_A_X, 6, [{ product: P6, quantity: "30" }]);
  await giveBack(STORE_A_X, p6Line!, "2", 2);
  await move(STORE_A_X, P6, "7");

  // P7@X: a line in another unit is counted, not summed; another name for one piece is summed.
  await sale(STORE_A_X, 5, [{ product: P7, quantity: "10" }, { product: P7, quantity: "4", unit: "unit" }, { product: P7, quantity: "3", unit: "box" }]);
  await move(STORE_A_X, P7, "20");

  // P8@S_NEW: 10 covered days.
  await sale(S_NEW, 5, [{ product: P8, quantity: "10" }]);
  await sale(S_NEW, 15, [{ product: P8, quantity: "6" }]);
  await move(S_NEW, P8, "1");

  // P12@X: looks short, was never counted.
  await sale(STORE_A_X, 3, [{ product: P12, quantity: "28" }]);
  await move(STORE_A_X, P12, "3");

  // Never listed.
  await sale(STORE_A_X, 3, [{ product: P10, quantity: "4" }]);
  await move(STORE_A_X, P10, "4");
  await admin.query(
    `INSERT INTO store_product_overrides (id, tenant_id, store_id, product_id, is_active, created_by, updated_by)
     VALUES ($1, $2, $3, $4, false, $5, $5)`,
    [a("1840f001"), TENANT_A, STORE_A_X, P11, ACTOR],
  );
  await move(STORE_A_X, P11, "4");
  await sale(STORE_B_X, 3, [{ product: PB, quantity: "4" }], { tenantId: TENANT_B });
  await move(STORE_B_X, PB, "4", { tenantId: TENANT_B });

  for (const id of [P1, P2, P3, P4, P5, P6, P7, P8, PRODUCT_A_ACTIVE]) await countAsRecorded(id);

  const live = await admin.query<{ id: string }>(
    `SELECT id::text FROM stores WHERE tenant_id = $1 AND deleted_at IS NULL ORDER BY id`,
    [TENANT_A],
  );
  expect(live.rows.map((r) => r.id)).toEqual([STORE_A_X, STORE_A_Y, S_NEW]);
}

@Module({
  imports: [
    ConsoleReorderSuggestionsModule,
    InventoryStoreDirectoryModule,
    InventorySalesHistoryModule,
    InventoryOpenQuarantineModule,
    InventoryErpStockGapsModule,
    InventoryPurchaseDatesModule,
  ],
})
class ReorderHttpHarness {}

beforeAll(async () => {
  ajv.addSchema(contractDocument(allContracts(), CONTRACT_ID) as object, CONTRACT_ID);
  const compiled = (name: string): ValidateFunction => {
    const v = ajv.getSchema(`${CONTRACT_ID}#/components/schemas/${name}`);
    if (!v) throw new Error(`ajv cannot resolve ${name}`);
    return v;
  };
  listSchema = compiled("ConsoleReorderSuggestionList");
  errorSchema = compiled("Error");

  try {
    env = await startPgEnv();
    await applyAllUpAndCreateAppRole(env);
    await seedConsoleCatalogFixture(env);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      dockerSkipped = true;
      // eslint-disable-next-line no-console
      console.warn(`\n[RT-1840 reorder] Docker NOT AVAILABLE: ${msg}\n`);
      return;
    }
    throw new Error(`Container start failed: ${msg}`);
  }
  await seedReorder();
  app = await bootScopedApp(env, ReorderHttpHarness, undefined, { authLookupPool: env.admin });
}, 240_000);

afterAll(async () => {
  if (app) await app.close();
  if (env) await stopPgEnv(env);
}, 60_000);

function skip(): boolean {
  if (dockerSkipped) {
    // eslint-disable-next-line no-console
    console.warn("[RT-1840 reorder] skipping — Docker unavailable");
    return true;
  }
  return false;
}

function get(session: string | null, query = ""): request.Test {
  const req = request(app!.getHttpServer()).get(`${PATH}${query}`);
  return session === null ? req : req.set("x-test-session", session);
}

function ok(res: request.Response): List {
  if (res.status !== 200) throw new Error(`expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  expect(res.headers["cache-control"]).toBe("no-store");
  if (!listSchema(res.body)) throw new Error(`contract violation: ${JSON.stringify(listSchema.errors)}`);
  return res.body as List;
}

function refused(res: request.Response, status: number, code: string): void {
  if (res.status !== status) throw new Error(`expected ${status} ${code}, got ${res.status}: ${JSON.stringify(res.body)}`);
  if (!errorSchema(res.body)) throw new Error(`contract violation: ${JSON.stringify(errorSchema.errors)}`);
  expect((res.body as { error: { code: string } }).error.code).toBe(code);
}

function notFound(res: request.Response): void {
  refused(res, 404, "not_found");
  expect((res.body as { error: object }).error).toEqual(expect.objectContaining(NOT_FOUND));
}

const pairsOf = (body: List): string[] => body.rows.map((r) => `${r.productId}@${r.storeId}`);
const expectedPairs = (keep: (store: StoreId) => boolean): string[] =>
  OWNER_ORDER.filter(([, s]) => keep(s)).map(([p, s]) => `${p}@${s}`);

function find(body: List, productId: ProductId, storeId: StoreId): Row {
  const row = body.rows.find((r) => r.productId === productId && r.storeId === storeId);
  if (!row) throw new Error(`${productId}@${storeId} not listed`);
  return row;
}

async function dayIn(tz: string, k: number): Promise<string> {
  const r = await env!.admin.query<{ d: string }>(`SELECT ${day(tz, k)}::text AS d`);
  return r.rows[0]!.d;
}

describe("RT-1840 consoleListReorderSuggestions — the hand examples", () => {
  it("1. 56 sold in 28 days, 10 on hand, 4 in transit → velocity 2, cover 5.0, suggested 14", async () => {
    if (skip()) return;
    const row = find(ok(await get(SES_OWNER_ALL, "?limit=100")), P1, STORE_A_X);
    expect(row).toEqual(
      expect.objectContaining({
        stockingUnit: "ea",
        unitsSold: "56.0000",
        velocityPerDay: "2.0000",
        sellableOnHand: "10.0000",
        inboundInTransit: "4.0000",
        coverState: "ok",
        daysOfCover: "5.0",
        suggestedQuantity: "14.0000",
        coveredDays: 28,
        shortHistory: false,
        velocityMayUnderstate: false,
        unitMismatchLines: 0,
        askedButUnavailable: { events: 0, quantityRequested: 0 },
      }),
    );
    expect(row.window).toEqual({ from: await dayIn(CAIRO, 28), to: await dayIn(CAIRO, 1) });
  });

  it("2. nothing sold in the window, 3 on hand → no_recent_sales, suggested 0", async () => {
    if (skip()) return;
    const row = find(ok(await get(SES_OWNER_ALL, "?limit=100")), P2, STORE_A_X);
    expect(row).toEqual(
      expect.objectContaining({
        unitsSold: "0.0000",
        velocityPerDay: "0.0000",
        sellableOnHand: "3.0000",
        coverState: "no_recent_sales",
        daysOfCover: null,
        suggestedQuantity: "0.0000",
      }),
    );
  });

  it("3. 28 sold, empty shelf, 9 asked → velocity 1, may understate, asked shown, suggested 14", async () => {
    if (skip()) return;
    const row = find(ok(await get(SES_OWNER_ALL, "?limit=100")), P3, STORE_A_X);
    expect(row).toEqual(
      expect.objectContaining({
        unitsSold: "28.0000",
        velocityPerDay: "1.0000",
        sellableOnHand: "0.0000",
        coverState: "ok",
        daysOfCover: "0.0",
        velocityMayUnderstate: true,
        askedButUnavailable: { events: 9, quantityRequested: 9 },
        suggestedQuantity: "14.0000",
      }),
    );
  });

  it("4. a negative on hand → unknown, suggested null", async () => {
    if (skip()) return;
    const row = find(ok(await get(SES_OWNER_ALL, "?limit=100")), P4, STORE_A_X);
    expect(row).toEqual(
      expect.objectContaining({
        sellableOnHand: "-2.0000",
        coverState: "unknown",
        daysOfCover: null,
        suggestedQuantity: null,
        velocityMayUnderstate: true,
      }),
    );
  });

  it("the suggestion follows target_cover_days", async () => {
    if (skip()) return;
    const body = ok(await get(SES_OWNER_ALL, "?limit=100&target_cover_days=28"));
    expect(body.targetCoverDays).toBe(28);
    expect(find(body, P1, STORE_A_X).suggestedQuantity).toBe("42.0000");
    expect(find(body, P3, STORE_A_X).suggestedQuantity).toBe("28.0000");
    expect(find(body, P8, S_NEW).suggestedQuantity).toBe("27.0000");
  });
});

describe("RTV-61 consoleListReorderSuggestions — trust", () => {
  it("a product never counted has no cover and no suggestion, in the place of its recorded figures", async () => {
    if (skip()) return;
    const body = ok(await get(SES_OWNER_ALL, "?limit=100"));
    expect(find(body, P12, STORE_A_X)).toEqual(
      expect.objectContaining({
        sellableOnHand: "3.0000",
        velocityPerDay: "1.0000",
        coverState: "unknown",
        daysOfCover: null,
        suggestedQuantity: null,
        trust: { state: "not_trusted", reason: "never_counted", salesLowerStock: false, lastCountedAt: null },
      }),
    );
    expect(body.rows.findIndex((r) => r.productId === P12)).toBe(2);
  });

  it("the trust of a row is its own store's: the same product, sold since its count at one of them", async () => {
    if (skip()) return;
    const [line] = await sale(STORE_A_Y, 1, [{ product: P1, quantity: "1" }]);
    try {
      const body = ok(await get(SES_OWNER_ALL, "?limit=100"));
      expect(find(body, P1, STORE_A_X).trust.state).toBe("trusted");
      expect(find(body, P1, STORE_A_Y).trust).toEqual(expect.objectContaining({ state: "not_trusted", reason: "sales_do_not_lower_stock" }));
    } finally {
      await env!.admin.query(`DELETE FROM sale_lines WHERE id = $1`, [line]);
    }
  });
});

describe("RT-1840 consoleListReorderSuggestions — the counting rules", () => {
  it("excludes a voided sale and an ad-hoc line", async () => {
    if (skip()) return;
    const row = find(ok(await get(SES_OWNER_ALL, "?limit=100")), P5, STORE_A_X);
    expect(row).toEqual(
      expect.objectContaining({ unitsSold: "14.0000", velocityPerDay: "0.5000", daysOfCover: "200.0", suggestedQuantity: "0.0000" }),
    );
  });

  it("nets a return inside the window", async () => {
    if (skip()) return;
    const row = find(ok(await get(SES_OWNER_ALL, "?limit=100")), P6, STORE_A_X);
    expect(row).toEqual(
      expect.objectContaining({ unitsSold: "28.0000", velocityPerDay: "1.0000", daysOfCover: "7.0", suggestedQuantity: "7.0000" }),
    );
  });

  it("counts a line in another unit and never sums it", async () => {
    if (skip()) return;
    const row = find(ok(await get(SES_OWNER_ALL, "?limit=100")), P7, STORE_A_X);
    expect(row).toEqual(
      expect.objectContaining({ unitsSold: "14.0000", unitMismatchLines: 1, velocityPerDay: "0.5000", daysOfCover: "40.0" }),
    );
  });

  it("divides a young store by the days it actually covers, in its own time zone", async () => {
    if (skip()) return;
    const row = find(ok(await get(SES_OWNER_ALL, "?limit=100")), P8, S_NEW);
    const r = await env!.admin.query<{ f: string; t: string }>(`SELECT ${day(RIYADH, 10)}::text AS f, ${day(RIYADH, 1)}::text AS t`);
    expect(row).toEqual(
      expect.objectContaining({
        coveredDays: 10,
        shortHistory: true,
        window: { from: r.rows[0]!.f, to: r.rows[0]!.t },
        unitsSold: "10.0000",
        velocityPerDay: "1.0000",
        daysOfCover: "1.0",
        suggestedQuantity: "13.0000",
      }),
    );
  });

  it("shortens every store's window after a recent sale-effects activation", async () => {
    if (skip()) return;
    const admin = env!.admin;
    await admin.query(
      `INSERT INTO tenant_inventory_settings (tenant_id, sale_effects_activated_at, sale_effects_activated_by, updated_by)
       VALUES ($1, ((${day(CAIRO, 7)})::timestamp + interval '1 hour') AT TIME ZONE '${CAIRO}', $2, $2)
       ON CONFLICT (tenant_id) DO UPDATE SET sale_effects_activated_at = EXCLUDED.sale_effects_activated_at,
                                             sale_effects_activated_by = EXCLUDED.sale_effects_activated_by`,
      [TENANT_A, ACTOR],
    );
    try {
      const row = find(ok(await get(SES_OWNER_ALL, "?limit=100")), P1, STORE_A_X);
      // Activated during X's local D7: its first complete day is D6, so D6..D1 = 6 days; only the D3 sale (28) is inside.
      expect(row).toEqual(expect.objectContaining({ coveredDays: 6, shortHistory: true, unitsSold: "28.0000" }));
      expect(row.velocityPerDay).toBe("4.6667");
      expect(row.window).toEqual({ from: await dayIn(CAIRO, 6), to: await dayIn(CAIRO, 1) });
    } finally {
      await admin.query(
        `UPDATE tenant_inventory_settings SET sale_effects_activated_at = NULL, sale_effects_activated_by = NULL WHERE tenant_id = $1`,
        [TENANT_A],
      );
    }
  });

  it("lists only carried pairs with a recent sale or stock; never another tenant", async () => {
    if (skip()) return;
    const body = ok(await get(SES_OWNER_ALL, "?limit=100"));
    for (const row of body.rows) expect(NEVER_LISTED.has(row.productId)).toBe(false);
    expect(body.rows.some((r) => r.storeId === STORE_B_X)).toBe(false);
  });
});

describe("RT-1840 consoleListReorderSuggestions — order, envelope and paging", () => {
  it("orders by recorded cover, then no recent sales, then an unknown on-hand, with the envelope", async () => {
    if (skip()) return;
    const before = Date.now();
    const body = ok(await get(SES_OWNER_ALL));
    expect(pairsOf(body)).toEqual(expectedPairs(() => true));
    expect(body.rows.map((r) => r.daysOfCover)).toEqual(["0.0", "1.0", null, "5.0", "7.0", "24.0", "40.0", "200.0", null, null, null]);
    expect(body).toEqual(
      expect.objectContaining({
        nextCursor: null,
        targetCoverDays: 14,
        completeness: "received_only",
        gaps: ["terminals_may_hold_unsent_sales"],
        salesLowerStock: false,
      }),
    );
    const span = await env!.admin.query<{ f: string; t: string }>(
      `SELECT LEAST(${day("UTC", 28)}, ${day(CAIRO, 28)}, ${day(RIYADH, 28)})::text AS f,
              GREATEST(${day("UTC", 1)}, ${day(CAIRO, 1)}, ${day(RIYADH, 1)})::text AS t`,
    );
    expect(body.window).toEqual({ from: span.rows[0]!.f, to: span.rows[0]!.t });
    expect(Date.parse(body.asOf)).toBeGreaterThanOrEqual(before - 5_000);
    expect(Date.parse(body.asOf)).toBeLessThanOrEqual(Date.now() + 5_000);
  });

  it("walks the same order page by page with the cursor", async () => {
    if (skip()) return;
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: string = `?limit=2${cursor === null ? "" : `&cursor=${cursor}`}`;
      const body = ok(await get(SES_OWNER_ALL, query));
      seen.push(...pairsOf(body));
      expect(body.rows.length).toBeLessThanOrEqual(2);
      cursor = body.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 10);
    expect(seen).toEqual(expectedPairs(() => true));
    expect(pages).toBe(6);
  });

  it("refuses a cursor issued for another query, and a forged one", async () => {
    if (skip()) return;
    const first = ok(await get(SES_OWNER_ALL, "?limit=2"));
    expect(first.nextCursor).not.toBeNull();
    refused(await get(SES_OWNER_ALL, `?limit=2&target_cover_days=7&cursor=${first.nextCursor}`), 400, "validation_error");
    refused(await get(SES_OWNER_ALL, `?limit=2&store_id=${STORE_A_X}&cursor=${first.nextCursor}`), 400, "validation_error");
    refused(await get(SES_OWNER_ALL, "?cursor=abc"), 400, "validation_error");
  });
});

describe("RT-1840 consoleListReorderSuggestions — scope and isolation", () => {
  it("store_manager reads only its stores (X + Y), and its active store when narrowed (Y)", async () => {
    if (skip()) return;
    expect(pairsOf(ok(await get(SES_MANAGER)))).toEqual(expectedPairs((s) => s !== S_NEW));
    expect(pairsOf(ok(await get(SES_MANAGER_ACTIVE)))).toEqual(expectedPairs((s) => s === STORE_A_Y));
    notFound(await get(SES_MANAGER, `?store_id=${S_NEW}`));
    notFound(await get(SES_MANAGER_ACTIVE, `?store_id=${STORE_A_X}`));
  });

  it("a specific tenant_admin reads only its granted store; store_id narrows the owner", async () => {
    if (skip()) return;
    expect(pairsOf(ok(await get(SES_ADMIN_SPEC)))).toEqual(expectedPairs((s) => s === STORE_A_X));
    expect(pairsOf(ok(await get(SES_OWNER_ALL, `?store_id=${STORE_A_Y.toUpperCase()}`)))).toEqual(
      expectedPairs((s) => s === STORE_A_Y),
    );
    notFound(await get(SES_ADMIN_SPEC, `?store_id=${STORE_A_Y}`));
  });

  it("an empty scope lists nothing", async () => {
    if (skip()) return;
    const body = ok(await get(SES_ADMIN_EMPTY));
    expect(body.rows).toEqual([]);
    expect(body.nextCursor).toBeNull();
  });

  it("a foreign, deleted or absent store is the non-disclosing 404", async () => {
    if (skip()) return;
    notFound(await get(SES_OWNER_ALL, `?store_id=${STORE_B_X}`));
    notFound(await get(SES_OWNER_ALL, `?store_id=${S_DELETED}`));
    notFound(await get(SES_OWNER_ALL, `?store_id=${NON_EXISTENT}`));
  });

  it("a role outside the list is the same 404 for any input; a bearer is 401", async () => {
    if (skip()) return;
    notFound(await get(SES_STAFF));
    notFound(await get(SES_STAFF, "?limit=0&target_cover_days=x"));
    const bearer = await request(app!.getHttpServer()).get(PATH).set("Authorization", `Bearer ${DASHBOARD_TOKEN}`);
    expect(bearer.status).toBe(401);
    expect((await request(app!.getHttpServer()).get(PATH)).status).toBe(401);
  });
});

describe("RT-1840 consoleListReorderSuggestions — query validation", () => {
  it.each([
    ["?target_cover_days=0"],
    ["?target_cover_days=91"],
    ["?target_cover_days=abc"],
    ["?target_cover_days=1.5"],
    ["?lead_time_days=-1"],
    ["?lead_time_days=61"],
    ["?lead_time_days=1.5"],
    ["?demand_change_percent=-51"],
    ["?demand_change_percent=201"],
    ["?demand_change_percent=%2B5"],
    ["?limit=0"],
    ["?limit=101"],
    ["?limit=5&limit=6"],
    ["?store_id=not-a-uuid"],
    [`?store_id=${STORE_A_X}&store_id=${STORE_A_Y}`],
    ["?cursor=not%20opaque"],
    ["?page_size=5"],
    ["?unknown=1"],
  ])("%s → 400 validation_error", async (query) => {
    if (skip()) return;
    refused(await get(SES_OWNER_ALL, query), 400, "validation_error");
  });
});

// Runs last on purpose: it adds its own rows (P12@Y) and must not change the shared order the earlier blocks assert.
describe("RT-1840 consoleListReorderSuggestions — rounding and window edges", () => {
  const P13 = a("1840000d");

  it("rounds the target need up before subtracting a fractional on-hand (5.5 → 6 − 2.5 = 3.5)", async () => {
    if (skip()) return;
    await product(P13);
    await sale(STORE_A_Y, 3, [{ product: P13, quantity: "11" }]);
    await move(STORE_A_Y, P13, "2.5");
    await countAsRecorded(P13);
    const row = find(ok(await get(SES_OWNER_ALL, `?store_id=${STORE_A_Y}&target_cover_days=14&limit=100`)), P13, STORE_A_Y);
    // ceil(11 × 14 / 28) = ceil(5.5) = 6, minus 2.5 on hand = 3.5. ceil(5.5 − 2.5) would be 3; no ceil would be 3.
    expect(row).toEqual(
      expect.objectContaining({
        unitsSold: "11.0000",
        sellableOnHand: "2.5000",
        inboundInTransit: "0.0000",
        coverState: "ok",
        suggestedQuantity: "3.5000",
      }),
    );
  });

  it("an activation today leaves no covered day: window.from is today, the day after to", async () => {
    if (skip()) return;
    const admin = env!.admin;
    await admin.query(
      `INSERT INTO tenant_inventory_settings (tenant_id, sale_effects_activated_at, sale_effects_activated_by, updated_by)
       VALUES ($1, now(), $2, $2)
       ON CONFLICT (tenant_id) DO UPDATE SET sale_effects_activated_at = EXCLUDED.sale_effects_activated_at,
                                             sale_effects_activated_by = EXCLUDED.sale_effects_activated_by`,
      [TENANT_A, ACTOR],
    );
    try {
      const row = find(ok(await get(SES_OWNER_ALL, "?limit=100")), P1, STORE_A_X);
      expect(row).toEqual(
        expect.objectContaining({ coveredDays: 0, shortHistory: true, coverState: "no_recent_sales", suggestedQuantity: "0.0000" }),
      );
      expect(row.window).toEqual({ from: await dayIn(CAIRO, 0), to: await dayIn(CAIRO, 1) });
    } finally {
      await admin.query(
        `UPDATE tenant_inventory_settings SET sale_effects_activated_at = NULL, sale_effects_activated_by = NULL WHERE tenant_id = $1`,
        [TENANT_A],
      );
    }
  });
});

// Adds its own pair (P14@Y), after every block that asserts the shared order.
describe("RTV-86 consoleListReorderSuggestions — lead time, demand change, reorder level, on order", () => {
  const P14 = a("1840000e");
  const SUPPLIER = a("1840f101");
  const ORDER = a("1840f102");
  const level = a("1840f103");
  const suggested = async (query = ""): Promise<Row> =>
    find(ok(await get(SES_OWNER_ALL, `?store_id=${STORE_A_Y}&limit=100${query}`)), P14, STORE_A_Y);

  beforeAll(async () => {
    if (dockerSkipped) return;
    await product(P14);
    // 56 sold in 28 days (2 a day), 10 on hand: 14 days need 28, so 18.
    await sale(STORE_A_Y, 3, [{ product: P14, quantity: "56" }]);
    await move(STORE_A_Y, P14, "10");
    await countAsRecorded(P14);
  });

  it("adds the lead time to the days to cover, and changes only the quantity", async () => {
    if (skip()) return;
    const before = await suggested();
    expect(before).toEqual(expect.objectContaining({ suggestedQuantity: "18.0000", onOrder: "0.0000", reorderLevel: null }));
    const after = await suggested("&lead_time_days=3");
    expect(after).toEqual({ ...before, suggestedQuantity: "24.0000" });
  });

  it("raises or lowers the expected demand by the percentage, rounding the need up", async () => {
    if (skip()) return;
    // ceil(28 × 1.25) = 35, minus 10.
    expect((await suggested("&demand_change_percent=25")).suggestedQuantity).toBe("25.0000");
    // ceil(28 × 0.5) = 14, minus 10.
    expect((await suggested("&demand_change_percent=-50")).suggestedQuantity).toBe("4.0000");
    const body = ok(await get(SES_OWNER_ALL, "?lead_time_days=2&demand_change_percent=10"));
    expect(body).toEqual(expect.objectContaining({ leadTimeDays: 2, demandChangePercent: 10 }));
  });

  it("never aims below the reorder level: the store's own level wins over the tenant's", async () => {
    if (skip()) return;
    const set = (id: string, storeId: string | null, value: string) =>
      env!.admin.query(
        `INSERT INTO product_stock_levels (id, tenant_id, store_id, product_id, reorder_level, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5::numeric, $6, $6)`,
        [id, TENANT_A, storeId, P14, value, ACTOR],
      );
    await set(level, null, "100");
    expect(await suggested()).toEqual(expect.objectContaining({ reorderLevel: "100.0000", suggestedQuantity: "90.0000" }));
    await set(a("1840f104"), STORE_A_Y, "20");
    // The pace needs 28, more than the store's level of 20.
    expect(await suggested()).toEqual(expect.objectContaining({ reorderLevel: "20.0000", suggestedQuantity: "18.0000" }));
    await env!.admin.query(`DELETE FROM product_stock_levels WHERE product_id = $1`, [P14]);
  });

  it("subtracts what open purchase orders still expect, only while orders are switched on", async () => {
    if (skip()) return;
    const admin = env!.admin;
    await admin.query(`INSERT INTO suppliers (id, tenant_id, name, created_by) VALUES ($1, $2, 'RTV-86', $3)`, [SUPPLIER, TENANT_A, ACTOR]);
    await admin.query(
      `INSERT INTO purchase_orders (id, tenant_id, store_id, supplier_id, supplier_name, order_date, currency_code, total_cost,
                                    status, created_by)
       VALUES ($1, $2, $3, $4, 'RTV-86', current_date, 'USD', 0, 'partly_received', $5)`,
      [ORDER, TENANT_A, STORE_A_Y, SUPPLIER, ACTOR],
    );
    await admin.query(
      `INSERT INTO purchase_order_lines (id, tenant_id, order_id, line_seq, tenant_product_ref, product_name, quantity,
                                         stocking_unit, unit_cost, line_cost, received_quantity)
       VALUES ($1, $2, $3, 1, $4, 'p', 12, 'ea', 0, 0, 5)`,
      [a("1840f105"), TENANT_A, ORDER, P14],
    );
    await admin.query(
      `INSERT INTO tenant_purchasing_settings (tenant_id, orders_enabled, orders_changed_at, orders_changed_by)
       VALUES ($1, true, now(), $2)
       ON CONFLICT (tenant_id) DO UPDATE SET orders_enabled = true, orders_changed_at = now(), orders_changed_by = $2`,
      [TENANT_A, ACTOR],
    );
    // 12 ordered, 5 received: 7 still expected.
    expect(await suggested()).toEqual(expect.objectContaining({ onOrder: "7.0000", suggestedQuantity: "11.0000" }));
    await admin.query(`UPDATE tenant_purchasing_settings SET orders_enabled = false WHERE tenant_id = $1`, [TENANT_A]);
    expect(await suggested()).toEqual(expect.objectContaining({ onOrder: "0.0000", suggestedQuantity: "18.0000" }));
  });
});
