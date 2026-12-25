/**
 * RTV-143 — the console not-selling stock read (`inventory/not-selling.yaml`, `consoleListNotSellingStock`) over HTTP
 * against real Postgres (Testcontainers, every migration, the NOBYPASSRLS `app_test` pool) and the real module graph
 * (`SessionOnlyAdminGuard`, `TenantContextGuard`, `RolesGuard`, `MembershipRepository`, the inverted ports' real
 * implementations). Only cookie authentication is faked: a header names the session; without it the real guard decides,
 * so a bearer is 401.
 *
 * `D(k)` is the store-local day k days before today; the window is D(60)..D(0): 60 complete days and today so far.
 *
 * Stores of tenant A: X (Africa/Cairo) and Y (UTC), created 200 days ago; S_SOLO (UTC), whose only selling product sold
 * in another unit; S_SUSP (Pacific/Auckland), suspended, created one microsecond before its local D(60); S_SILENT (UTC),
 * which sold nothing in the window; S_NEW (Asia/Riyadh), created at its local midnight of D(60): not before the window.
 *
 * Every product is named for the rule it proves; `LISTED` below is the owner's whole list in contract order, with the
 * age in days of what each row is ordered by (its last arrival, or its first record when no arrival is on record).
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { Module, type INestApplication } from "@nestjs/common";
import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import request from "supertest";

import { InventoryErpStockGapsModule } from "../../../src/erp-sync/inventory-erp-stock-gaps.module";
import { ConsoleNotSellingModule } from "../../../src/inventory/not-selling/not-selling.module";
import { InventoryPurchaseDatesModule } from "../../../src/purchasing/inventory-purchase-dates.module";
import { InventoryOpenQuarantineModule } from "../../../src/sales/inventory-open-quarantine.module";
import { InventorySalesHistoryModule } from "../../../src/sales/inventory-sales-history.module";
import { InventoryStoreDirectoryModule } from "../../../src/stores/inventory-store-directory.module";
import { allContracts, contractDocument } from "../../_helpers/openapi-contract";
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../../_helpers/postgres-container";
import { STORE_A_X, STORE_A_Y, STORE_B_X, TENANT_A, TENANT_B } from "../../catalog/__support__/isolation-harness";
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

const PATH = "/api/v1/inventory/not-selling";
const CONTRACT_ID = "not-selling";
const NOT_FOUND = { code: "not_found", message: "Not Found" };

const a = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const b = (tag: string): string => `0b000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const ACTOR = a("143e01");
const DEVICE_X = a("143de01");

const S_SOLO = a("143a5a3");
const S_SUSP = a("143a5a4");
const S_SILENT = a("143a5a5");
const S_NEW = a("143a5a6");

const CAIRO = "Africa/Cairo";
const AUCKLAND = "Pacific/Auckland";
const RIYADH = "Asia/Riyadh";
const TZ: Readonly<Record<string, string>> = {
  [STORE_A_X]: CAIRO,
  [STORE_A_Y]: "UTC",
  [S_SOLO]: "UTC",
  [S_SUSP]: AUCKLAND,
  [S_SILENT]: "UTC",
  [S_NEW]: RIYADH,
  [STORE_B_X]: "UTC",
};
const tzOf = (storeId: string): string => TZ[storeId] ?? "UTC";

const product_ = (n: number): string => a(`14300${n.toString(16).padStart(3, "0")}`);
/** Sells at X, so X always "sold something else"; also stocked at Y, where it does not sell. */
const SELLS = product_(1);
const NO_ARRIVAL = product_(2);
const ERP_SUPPLIER = product_(3);
const TIE_EARLIER = product_(6); // one microsecond before TIE_1 and TIE_2, with the larger id
const TIE_1 = product_(4);
const TIE_2 = product_(5);
const SUPPLIER = product_(7);
const CANCELLED = product_(8);
const REVERSED_OUT = product_(9);
const NOT_ARRIVALS = product_(10);
const RETIRED = product_(11);
const INACTIVE = product_(12);
const NOT_AT_STORE = product_(13);
const RETURNS_ONLY = product_(14);
const RETURNED_ALL = product_(15);
const VOIDED = product_(16);
const OTHER_UNIT = product_(17);
const SOLD_TODAY = product_(18);
const SOLD_BEFORE = product_(19);
const ASKED = product_(20);
const NEVER_COUNTED = product_(21);
const BATCH = product_(22);
const RECORDED_D61 = product_(23);
const TRANSFER = product_(24);
const MANUAL = product_(25);
const ARRIVED_D61 = product_(26);
const OVERRIDE_RETIRED = product_(27);
const PIECE_RETURNED = product_(28); // sold under two names for one piece, and all of it returned
const GONE_ON_D60 = product_(29); // still in stock when the window started

// Excluded.
const NEW_SUPPLIER = product_(40);
const NEW_TRANSFER = product_(41);
const NEW_MANUAL = product_(42);
const NEW_ERP = product_(43);
const RECORDED_YESTERDAY = product_(44);
const RECORDED_D60 = product_(45);
const ARRIVED_D60 = product_(46);
const SOLD_D60 = product_(47);
const SOLD_D1 = product_(48);
const UNIT_AND_SOLD = product_(49);
const NEW_MADE = product_(53);
const ZERO = product_(50);
const NEGATIVE = product_(51);
const DAMAGED_ONLY = product_(52);
// Sold out before the window, stock again since: it could not have sold for the window.
const BACK_BY_RETURN = product_(54);
const BACK_BY_ADJUSTMENT = product_(55);
const BACK_FROM_DAMAGED = product_(56);
const GONE_ON_D61 = product_(57);
const SOLD_AS_UNIT = product_(58);
const SOLD_TOMORROW = product_(59); // a till whose clock is ahead
const PB = b("14300b01");

// Other stores.
const Y_STOCK = product_(60);
const SOLO = product_(61);
const SOLO_OTHER = product_(62);
const SUSP_STOCK = product_(63);
const SUSP_SELLS = product_(64);
const UNSEEN = product_(65);

interface Expected {
  readonly product: string;
  readonly store: string;
  /** Days of age of the row's order key. */
  readonly age: number;
  readonly state: "no_sale" | "cannot_tell";
}
const at = (product: string, store: string, age: number, state: Expected["state"] = "no_sale"): Expected => ({
  product,
  store,
  age,
  state,
});

/** The owner's whole list: no_sale before cannot_tell, the oldest first, then store, then product. */
const LISTED: readonly Expected[] = [
  at(NO_ARRIVAL, STORE_A_X, 120),
  at(ERP_SUPPLIER, STORE_A_X, 100),
  at(TIE_EARLIER, STORE_A_X, 95),
  at(TIE_1, STORE_A_X, 95),
  at(TIE_2, STORE_A_X, 95),
  at(SUPPLIER, STORE_A_X, 90),
  at(CANCELLED, STORE_A_X, 90),
  at(REVERSED_OUT, STORE_A_X, 90),
  at(NOT_ARRIVALS, STORE_A_X, 90),
  at(RETIRED, STORE_A_X, 90),
  at(INACTIVE, STORE_A_X, 90),
  at(NOT_AT_STORE, STORE_A_X, 90),
  at(RETURNS_ONLY, STORE_A_X, 90),
  at(RETURNED_ALL, STORE_A_X, 90),
  at(VOIDED, STORE_A_X, 90),
  at(SOLD_BEFORE, STORE_A_X, 90),
  at(ASKED, STORE_A_X, 90),
  at(NEVER_COUNTED, STORE_A_X, 90),
  at(BATCH, STORE_A_X, 90),
  // First recorded on D(61), with an arrival dated D(90): ordered by the arrival.
  at(RECORDED_D61, STORE_A_X, 90),
  at(OVERRIDE_RETIRED, STORE_A_X, 90),
  at(PIECE_RETURNED, STORE_A_X, 90),
  at(GONE_ON_D60, STORE_A_X, 90),
  at(SELLS, STORE_A_Y, 90),
  at(Y_STOCK, STORE_A_Y, 90),
  at(SOLO_OTHER, S_SOLO, 90),
  at(SUSP_STOCK, S_SUSP, 90),
  at(TRANSFER, STORE_A_X, 80),
  at(MANUAL, STORE_A_X, 70),
  at(ARRIVED_D61, STORE_A_X, 61),
  at(OTHER_UNIT, STORE_A_X, 90, "cannot_tell"),
];

interface Row {
  storeId: string;
  storeName: string;
  storeStatus: "active" | "inactive";
  productId: string;
  productName: string;
  catalogStatus: string;
  trackingMode: string;
  stockingUnit: string;
  sellableOnHand: string;
  salesState: string;
  unitsSold: string;
  soldLines: number;
  unitMismatchLines: number;
  window: { from: string; to: string };
  lastArrival: { at: string; source: string } | null;
  askedButUnavailable: { events: number; quantityRequested: number };
  trust: { state: string; reason: string | null; salesLowerStock: boolean; lastCountedAt: string | null };
}
interface List {
  rows: Row[];
  nextCursor: string | null;
  asOf: string;
  windowDays: number;
  window: { from: string; to: string };
  completeness: string;
  gaps: string[];
  salesLowerStock: boolean;
  storesNotEvaluated: { storeId: string; storeName: string; reason: string }[];
}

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
  return prefix(`143${kind}${seq.toString(16).padStart(4, "0")}`);
};
/** `D(k)` of a time zone, as SQL. */
const day = (tz: string, k: number): string => `((now() AT TIME ZONE '${tz}')::date - ${k})`;
/** The instant `time` on `D(k)` of `tz`, as SQL; `k = 0` is now, so nothing is ever in the future. */
const instant = (k: number, tz = "UTC", time = "10:00"): string =>
  k === 0 ? "now()" : `((${day(tz, k)} + time '${time}') AT TIME ZONE '${tz}')`;

async function product(
  id: string,
  opts: { tenantId?: string; active?: boolean; retired?: boolean; tracking?: "batch" } = {},
): Promise<void> {
  await env!.admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, is_active, retired_at, tracking_mode, created_by, updated_by)
     VALUES ($1, $2, $3, 'standard', $4, CASE WHEN $5 THEN now() END, $6, $7, $7)`,
    [id, opts.tenantId ?? TENANT_A, `RTV143 ${id.slice(-3)}`, opts.active ?? true, opts.retired ?? false, opts.tracking ?? "none", ACTOR],
  );
}

type Kind = "adjustment" | "supplier" | "erp_supplier" | "transfer_in" | "manual" | "sale_void" | "sale_return" | "erp_reversal" | "erp_made";

const KINDS: Readonly<Record<Kind, { movementType: string; eventType: string; origin: "retail" | "erp_external" }>> = {
  adjustment: { movementType: "adjustment", eventType: "adjustment", origin: "retail" },
  supplier: { movementType: "inbound", eventType: "purchase_receipt", origin: "retail" },
  erp_supplier: { movementType: "inbound", eventType: "erp_procurement_receipt", origin: "erp_external" },
  transfer_in: { movementType: "transfer_in", eventType: "transfer", origin: "retail" },
  manual: { movementType: "inbound", eventType: "adjustment", origin: "retail" },
  sale_void: { movementType: "inbound", eventType: "sale_void", origin: "retail" },
  sale_return: { movementType: "inbound", eventType: "sale_return", origin: "retail" },
  erp_made: { movementType: "inbound", eventType: "erp_manufacturing", origin: "erp_external" },
  erp_reversal: { movementType: "outbound", eventType: "erp_correction", origin: "erp_external" },
};

interface MoveOptions {
  readonly store?: string;
  readonly tenantId?: string;
  readonly unit?: string;
  readonly status?: string;
  /** SQL instants; `recorded` defaults to `happened`. */
  readonly happened?: string;
  readonly recorded?: string;
  readonly compensates?: string;
}

/** One movement of `quantity`, by default at X, D(90). */
async function move(productId: string, quantity: string, kind: Kind, opts: MoveOptions = {}): Promise<string> {
  const tenantId = opts.tenantId ?? TENANT_A;
  const storeId = opts.store ?? STORE_A_X;
  const happened = opts.happened ?? instant(90);
  const recorded = opts.recorded ?? happened;
  const id = next(tenantId === TENANT_A ? a : b, "d");
  const { movementType, eventType, origin } = KINDS[kind];
  await env!.admin.query(
    `INSERT INTO stock_movements
       (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, reason,
        occurred_at, received_at, created_at, created_by, origin, event_type, event_ref_id, compensates_effect_id,
        stock_location_id, inventory_status)
     VALUES ($1, $2, $3, $4, $5::numeric, $6, $7, 'rtv143 seed', ${happened}, ${recorded}, ${recorded}, $8, $9, $10, gen_random_uuid(), $11,
             (SELECT id FROM stock_locations WHERE store_id = $3::uuid AND kind = 'primary'), $12)`,
    [id, tenantId, storeId, movementType, quantity, opts.unit ?? "ea", productId, ACTOR, origin, eventType,
     opts.compensates ?? null, opts.status ?? "sellable"],
  );
  return id;
}

interface LineSpec {
  readonly product: string | null;
  readonly quantity: string;
  readonly unit?: string;
}

/** One sale with `lines` on `D(daysAgo)` of the store's zone; returns the line ids in order. */
async function sale(
  storeId: string,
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
     VALUES ($1, $2, $3, 'USD', 1.0000, now(), ${day(tz, daysAgo)}, 'rtv143-pos', $5, 'h', $4)`,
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
       VALUES ($1, $2, $3, $4, ${day(tz, daysAgo)}, 'rtv143-pos', $6, 'h', $5)`,
      [next(a, "7"), id, tenantId, storeId, ACTOR, `void-${id}`],
    );
  }
  return ids;
}

/** A return of `quantity` of `lineId` on `D(daysAgo)`. */
async function giveBack(storeId: string, lineId: string, quantity: string, daysAgo: number): Promise<void> {
  const returnId = next(a, "9");
  await env!.admin.query(
    `INSERT INTO sale_returns (id, sale_id, tenant_id, store_id, return_seq, business_date, currency_code, return_total,
                               source_system, external_id, payload_hash, created_by)
     SELECT $1, l.sale_id, l.tenant_id, l.store_id,
            1 + (SELECT count(*) FROM sale_returns r WHERE r.sale_id = l.sale_id), ${day(tzOf(storeId), daysAgo)}, 'USD', 1.0000, 'rtv143-pos', $4, 'h', $3
       FROM sale_lines l WHERE l.id = $2`,
    [returnId, lineId, ACTOR, `return-${returnId}`],
  );
  await env!.admin.query(
    `INSERT INTO sale_return_lines (id, return_id, sale_line_id, tenant_id, store_id, quantity, line_amount, returned_quantity_after)
     VALUES ($1, $2, $3, $4, $5, $6::numeric, 1.0000, $6::numeric)`,
    [next(a, "a"), returnId, lineId, TENANT_A, storeId, quantity],
  );
}

async function lostDemand(productId: string, daysAgo: number, quantity: number): Promise<void> {
  await env!.admin.query(
    `INSERT INTO lost_demand_events
       (id, tenant_id, store_id, client_event_id, terminal_id, operator_id, reason, item_kind, product_id,
        quantity_requested, business_day, captured_at)
     VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), $3, $4, 'out_of_stock', 'product', $5, $6,
             ${day(CAIRO, daysAgo)}, now())`,
    [TENANT_A, STORE_A_X, DEVICE_X, ACTOR, productId, quantity],
  );
}

/** An immediate count of the product wherever it is stocked, now, of exactly what is recorded: its figure is trusted. */
async function countAsRecorded(productId: string): Promise<void> {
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

async function store(id: string, code: string, createdAt: string, active = true): Promise<void> {
  await env!.admin.query(
    `INSERT INTO stores (id, tenant_id, code, name, timezone, created_at, is_active) VALUES ($1, $2, $3, $4, $5, ${createdAt}, $6)`,
    [id, TENANT_A, code, `RTV-143 ${code}`, tzOf(id), active],
  );
}

async function seedStores(): Promise<void> {
  const admin = env!.admin;
  await admin.query(`UPDATE stores SET created_at = now() - interval '200 days', timezone = 'UTC' WHERE tenant_id IN ($1, $2)`, [
    TENANT_A,
    TENANT_B,
  ]);
  await admin.query(`UPDATE stores SET timezone = $2 WHERE id = $1`, [STORE_A_X, CAIRO]);
  await store(S_SOLO, "rtv143-solo", "now() - interval '200 days'");
  await store(S_SUSP, "rtv143-susp", `(${day(AUCKLAND, 60)})::timestamp AT TIME ZONE '${AUCKLAND}' - interval '1 microsecond'`, false);
  await store(S_SILENT, "rtv143-silent", "now() - interval '200 days'");
  await store(S_NEW, "rtv143-new", `(${day(RIYADH, 60)})::timestamp AT TIME ZONE '${RIYADH}'`);
  await admin.query(
    `INSERT INTO devices (id, tenant_id, store_id, label, token_hash) VALUES ($1, $2, $3, 'rtv143-x', decode(md5('rtv143-x'), 'hex'))`,
    [DEVICE_X, TENANT_A, STORE_A_X],
  );
}

async function seedProducts(): Promise<void> {
  const special = new Set([RETIRED, INACTIVE, BATCH, PB]);
  const all = [
    SELLS, NO_ARRIVAL, ERP_SUPPLIER, TIE_EARLIER, TIE_1, TIE_2, SUPPLIER, CANCELLED, REVERSED_OUT, NOT_ARRIVALS, RETIRED,
    INACTIVE, NOT_AT_STORE, RETURNS_ONLY, RETURNED_ALL, VOIDED, OTHER_UNIT, SOLD_TODAY, SOLD_BEFORE, ASKED, NEVER_COUNTED,
    BATCH, RECORDED_D61, TRANSFER, MANUAL, ARRIVED_D61, OVERRIDE_RETIRED, NEW_SUPPLIER, NEW_TRANSFER, NEW_MANUAL, NEW_ERP, NEW_MADE,
    RECORDED_YESTERDAY, RECORDED_D60, ARRIVED_D60, SOLD_D60, SOLD_D1, UNIT_AND_SOLD, ZERO, NEGATIVE, DAMAGED_ONLY, Y_STOCK,
    SOLO, SOLO_OTHER, SUSP_STOCK, SUSP_SELLS, UNSEEN, PIECE_RETURNED, GONE_ON_D60, BACK_BY_RETURN, BACK_BY_ADJUSTMENT,
    BACK_FROM_DAMAGED, GONE_ON_D61, SOLD_AS_UNIT, SOLD_TOMORROW,
  ];
  for (const id of all) if (!special.has(id)) await product(id);
  await product(RETIRED, { retired: true, active: false });
  await product(INACTIVE, { active: false });
  await product(BATCH, { tracking: "batch" });
  await product(PB, { tenantId: TENANT_B });
  const override = (id: string, productId: string, retired: boolean) =>
    env!.admin.query(
      `INSERT INTO store_product_overrides (id, tenant_id, store_id, product_id, is_active, retired_at, created_by, updated_by)
       VALUES ($1, $2, $3, $4, false, CASE WHEN $6 THEN now() END, $5, $5)`,
      [id, TENANT_A, STORE_A_X, productId, ACTOR, retired],
    );
  await override(a("143f001"), NOT_AT_STORE, false);
  await override(a("143f002"), OVERRIDE_RETIRED, true);
}

/** Stock held since long ago with no arrival on record: an adjustment on D(90). */
const oldStock = (productId: string, opts: MoveOptions = {}): Promise<string> => move(productId, "5", "adjustment", opts);

async function seedArrivals(): Promise<void> {
  await move(NO_ARRIVAL, "3", "adjustment", { happened: instant(120) });
  await move(ERP_SUPPLIER, "4", "erp_supplier", { happened: instant(100) });
  await move(TIE_1, "1", "supplier", { happened: instant(95) });
  await move(TIE_2, "1", "supplier", { happened: instant(95) });
  await move(TIE_EARLIER, "1", "supplier", { happened: `${instant(95)} - interval '1 microsecond'` });
  await move(SUPPLIER, "10", "supplier");
  await move(TRANSFER, "6", "transfer_in", { happened: instant(80) });
  await move(MANUAL, "2", "manual", { happened: instant(70) });
  // A supplier receipt of D(3) that ERPNext cancelled: neither it nor its cancellation is an arrival.
  await move(CANCELLED, "10", "supplier");
  const cancelled = await move(CANCELLED, "7", "erp_supplier", { happened: instant(3) });
  await move(CANCELLED, "-7", "erp_reversal", { happened: instant(2), compensates: cancelled });
  // An outbound entry that ERPNext cancelled: the positive cancelling entry brings no goods.
  await oldStock(REVERSED_OUT);
  const out = await move(REVERSED_OUT, "-2", "erp_reversal", { happened: instant(5) });
  await move(REVERSED_OUT, "2", "erp_supplier", { happened: instant(2), compensates: out });
  // Customer returns and voids are not arrivals.
  await oldStock(NOT_ARRIVALS);
  await move(NOT_ARRIVALS, "1", "sale_void", { happened: instant(4) });
  await move(NOT_ARRIVALS, "1", "sale_return", { happened: instant(3) });
  await move(NOT_ARRIVALS, "1", "adjustment", { happened: instant(2) });
  // A recent arrival excludes.
  for (const id of [NEW_SUPPLIER, NEW_TRANSFER, NEW_MANUAL, NEW_ERP, NEW_MADE]) await oldStock(id);
  await move(NEW_SUPPLIER, "1", "supplier", { happened: instant(10) });
  await move(NEW_TRANSFER, "1", "transfer_in", { happened: instant(5) });
  await move(NEW_MANUAL, "1", "manual", { happened: instant(0) });
  await move(NEW_ERP, "1", "erp_supplier", { happened: instant(3) });
  await move(NEW_MADE, "1", "erp_made", { happened: instant(3) });
}

/** The edges of "before the window", in X's own time zone. */
async function seedEdges(): Promise<void> {
  await move(RECORDED_YESTERDAY, "5", "manual", { happened: instant(90), recorded: instant(1) });
  await move(RECORDED_D60, "5", "manual", { happened: instant(90), recorded: instant(60, CAIRO, "00:00") });
  await move(RECORDED_D61, "5", "manual", { happened: instant(90), recorded: instant(61, CAIRO, "23:59") });
  // 00:30 on D(60) in Cairo is still D(61) in UTC.
  await oldStock(ARRIVED_D60);
  await move(ARRIVED_D60, "1", "supplier", { happened: instant(60, CAIRO, "00:30") });
  await oldStock(ARRIVED_D61);
  await move(ARRIVED_D61, "1", "supplier", { happened: instant(61, CAIRO, "23:30") });
}

async function seedSales(): Promise<void> {
  // X sells.
  await oldStock(SELLS);
  await sale(STORE_A_X, 2, [{ product: SELLS, quantity: "3" }]);
  for (const id of [RETIRED, INACTIVE, NOT_AT_STORE, OVERRIDE_RETIRED, RETURNS_ONLY, RETURNED_ALL, VOIDED, OTHER_UNIT,
    SOLD_TODAY, SOLD_BEFORE, ASKED, NEVER_COUNTED, BATCH, SOLD_D60, SOLD_D1, UNIT_AND_SOLD]) {
    await oldStock(id);
  }
  const [before] = await sale(STORE_A_X, 70, [{ product: RETURNS_ONLY, quantity: "5" }]);
  await giveBack(STORE_A_X, before!, "2", 3);
  const [bought] = await sale(STORE_A_X, 4, [{ product: RETURNED_ALL, quantity: "4" }]);
  await giveBack(STORE_A_X, bought!, "4", 2);
  await sale(STORE_A_X, 4, [{ product: VOIDED, quantity: "4" }], { voided: true });
  await sale(STORE_A_X, 5, [{ product: OTHER_UNIT, quantity: "2", unit: "box" }]);
  await sale(STORE_A_X, 5, [{ product: UNIT_AND_SOLD, quantity: "2", unit: "box" }, { product: UNIT_AND_SOLD, quantity: "1" }]);
  await sale(STORE_A_X, 0, [{ product: SOLD_TODAY, quantity: "1" }]);
  await sale(STORE_A_X, 61, [{ product: SOLD_BEFORE, quantity: "1" }]);
  await sale(STORE_A_X, 60, [{ product: SOLD_D60, quantity: "1" }]);
  await sale(STORE_A_X, 1, [{ product: SOLD_D1, quantity: "1" }]);
  // Three requests in the window (3 + 2 + 9), today's included; D(61) is outside it.
  await lostDemand(ASKED, 60, 3);
  await lostDemand(ASKED, 1, 2);
  await lostDemand(ASKED, 61, 7);
  await lostDemand(ASKED, 0, 9);
}

/** Stock that ran out before, at or after the start of the window, and came back. */
async function seedSoldOut(): Promise<void> {
  const soldOut = async (productId: string, ranOut: string): Promise<void> => {
    await move(productId, "5", "adjustment", { happened: instant(120) });
    await move(productId, "-5", "adjustment", { happened: ranOut });
  };
  await soldOut(BACK_BY_RETURN, instant(100));
  await move(BACK_BY_RETURN, "1", "sale_return", { happened: instant(1) });
  await soldOut(BACK_BY_ADJUSTMENT, instant(100));
  await move(BACK_BY_ADJUSTMENT, "1", "adjustment", { happened: instant(1) });
  // A status move is one adjustment out of a status and one into the other.
  await move(BACK_FROM_DAMAGED, "5", "adjustment", { happened: instant(120) });
  for (const [quantity, status, happened] of [
    ["-5", "sellable", instant(100)],
    ["5", "damaged", instant(100)],
    ["-5", "damaged", instant(1)],
    ["5", "sellable", instant(1)],
  ] as const) {
    await move(BACK_FROM_DAMAGED, quantity, "adjustment", { status, happened });
  }
  // The start of the window is X's local midnight of D(60): 00:30 that day is still D(61) in UTC.
  await oldStock(GONE_ON_D60);
  await move(GONE_ON_D60, "-5", "adjustment", { happened: instant(60, CAIRO, "00:30") });
  await move(GONE_ON_D60, "1", "adjustment", { happened: instant(1) });
  await oldStock(GONE_ON_D61);
  await move(GONE_ON_D61, "-5", "adjustment", { happened: instant(61, CAIRO, "23:30") });
  await move(GONE_ON_D61, "1", "adjustment", { happened: instant(1) });
}

/** Two names for one piece (RTV-107), and a sale dated tomorrow. */
async function seedPieceNamesAndTomorrow(): Promise<void> {
  for (const id of [SOLD_AS_UNIT, PIECE_RETURNED, SOLD_TOMORROW]) await oldStock(id);
  await sale(STORE_A_X, 5, [{ product: SOLD_AS_UNIT, quantity: "1", unit: "unit" }]);
  const lines = await sale(STORE_A_X, 5, [
    { product: PIECE_RETURNED, quantity: "2", unit: "Nos" },
    { product: PIECE_RETURNED, quantity: "1", unit: "\u0642\u0637\u0639\u0629" },
  ]);
  await giveBack(STORE_A_X, lines[0]!, "2", 4);
  await giveBack(STORE_A_X, lines[1]!, "1", 4);
  await sale(STORE_A_X, -1, [{ product: SOLD_TOMORROW, quantity: "1" }]);
}

async function seedExcludedStock(): Promise<void> {
  await move(ZERO, "5", "adjustment");
  await move(ZERO, "-5", "adjustment");
  await move(NEGATIVE, "-2", "adjustment");
  await move(DAMAGED_ONLY, "5", "adjustment", { status: "damaged" });
}

async function seedOtherStores(): Promise<void> {
  // Y sells Y_STOCK's neighbour UNSEEN (no stock), and stocks SELLS, which it does not sell.
  await oldStock(SELLS, { store: STORE_A_Y });
  await oldStock(Y_STOCK, { store: STORE_A_Y });
  await sale(STORE_A_Y, 3, [{ product: UNSEEN, quantity: "1" }]);
  // S_SOLO's only selling product sold in another unit: nothing ELSE sold, so it is not listed; its neighbour is.
  await oldStock(SOLO, { store: S_SOLO });
  await oldStock(SOLO_OTHER, { store: S_SOLO });
  await sale(S_SOLO, 3, [{ product: SOLO, quantity: "1", unit: "box" }]);
  // Suspended: still holds stock.
  await oldStock(SUSP_STOCK, { store: S_SUSP });
  await sale(S_SUSP, 3, [{ product: SUSP_SELLS, quantity: "1" }]);
  // Silent: a sale before the window, a voided one and an ad-hoc line are not "sold something".
  await oldStock(SUPPLIER, { store: S_SILENT });
  await sale(S_SILENT, 61, [{ product: UNSEEN, quantity: "1" }]);
  await sale(S_SILENT, 3, [{ product: UNSEEN, quantity: "1" }], { voided: true });
  await sale(S_SILENT, 3, [{ product: null, quantity: "1" }]);
  // Young.
  await oldStock(SUPPLIER, { store: S_NEW });
  await sale(S_NEW, 3, [{ product: UNSEEN, quantity: "1" }]);
  // Another tenant.
  await move(PB, "4", "adjustment", { tenantId: TENANT_B, store: STORE_B_X });
  await sale(STORE_B_X, 3, [{ product: null, quantity: "1" }], { tenantId: TENANT_B });
}

async function seed(): Promise<void> {
  await env!.admin.query(`INSERT INTO users (id, email) VALUES ($1, 'rtv143-actor@example.test')`, [ACTOR]);
  await seedStores();
  await seedProducts();
  await seedArrivals();
  await seedEdges();
  await seedSales();
  await seedSoldOut();
  await seedPieceNamesAndTomorrow();
  await seedExcludedStock();
  await seedOtherStores();
  for (const id of new Set(LISTED.map((e) => e.product))) if (id !== NEVER_COUNTED) await countAsRecorded(id);
}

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
class NotSellingHttpHarness {}

beforeAll(async () => {
  ajv.addSchema(contractDocument(allContracts(), CONTRACT_ID) as object, CONTRACT_ID);
  const compiled = (name: string): ValidateFunction => {
    const v = ajv.getSchema(`${CONTRACT_ID}#/components/schemas/${name}`);
    if (!v) throw new Error(`ajv cannot resolve ${name}`);
    return v;
  };
  listSchema = compiled("ConsoleNotSellingList");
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
      console.warn(`\n[RTV-143 not-selling] Docker NOT AVAILABLE: ${msg}\n`);
      return;
    }
    throw new Error(`Container start failed: ${msg}`);
  }
  await seed();
  app = await bootScopedApp(env, NotSellingHttpHarness, undefined, { authLookupPool: env.admin });
}, 240_000);

afterAll(async () => {
  if (app) await app.close();
  if (env) await stopPgEnv(env);
}, 60_000);

function skip(): boolean {
  if (dockerSkipped) {
    // eslint-disable-next-line no-console
    console.warn("[RTV-143 not-selling] skipping — Docker unavailable");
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
const expectedPairs = (keep: (store: string) => boolean = () => true): string[] =>
  LISTED.filter((e) => keep(e.store)).map((e) => `${e.product}@${e.store}`);

async function full(session = SES_OWNER_ALL): Promise<List> {
  return ok(await get(session, "?limit=100"));
}

function find(body: List, productId: string, storeId = STORE_A_X): Row {
  const row = body.rows.find((r) => r.productId === productId && r.storeId === storeId);
  if (!row) throw new Error(`${productId}@${storeId} not listed`);
  return row;
}

const listed = (body: List, productId: string, storeId = STORE_A_X): boolean =>
  body.rows.some((r) => r.productId === productId && r.storeId === storeId);

async function scalar(expression: string): Promise<string> {
  const r = await env!.admin.query<{ v: string }>(`SELECT (${expression})::text AS v`);
  return r.rows[0]!.v;
}

/** An SQL instant as the wire renders it. */
async function wire(expression: string): Promise<string> {
  const r = await env!.admin.query<{ v: Date }>(`SELECT ${expression} AS v`);
  return r.rows[0]!.v.toISOString();
}

describe("RTV-143 consoleListNotSellingStock — the list and its envelope", () => {
  it("lists exactly the pairs that hold stock and did not sell, in contract order", async () => {
    if (skip()) return;
    const before = Date.now();
    const body = await full();
    expect(pairsOf(body)).toEqual(expectedPairs());
    expect(body.rows.map((r) => r.salesState)).toEqual(LISTED.map((e) => e.state));
    expect(body).toEqual(
      expect.objectContaining({
        nextCursor: null,
        windowDays: 60,
        completeness: "received_only",
        gaps: ["terminals_may_hold_unsent_sales"],
        salesLowerStock: false,
      }),
    );
    const zones = [CAIRO, "UTC", AUCKLAND, RIYADH];
    expect(body.window).toEqual({
      from: await scalar(`LEAST(${zones.map((z) => day(z, 60)).join(", ")})`),
      to: await scalar(`GREATEST(${zones.map((z) => day(z, 0)).join(", ")})`),
    });
    expect(Date.parse(body.asOf)).toBeGreaterThanOrEqual(before - 5_000);
    expect(Date.parse(body.asOf)).toBeLessThanOrEqual(Date.now() + 5_000);
  });

  it("renders a row of a supplier arrival", async () => {
    if (skip()) return;
    expect(find(await full(), SUPPLIER)).toEqual({
      storeId: STORE_A_X,
      storeName: expect.any(String),
      storeStatus: "active",
      productId: SUPPLIER,
      productName: `RTV143 ${SUPPLIER.slice(-3)}`,
      catalogStatus: "active",
      trackingMode: "none",
      stockingUnit: "ea",
      sellableOnHand: "10.0000",
      salesState: "no_sale",
      unitsSold: "0.0000",
      soldLines: 0,
      unitMismatchLines: 0,
      window: { from: await scalar(day(CAIRO, 60)), to: await scalar(day(CAIRO, 0)) },
      lastArrival: { at: await wire(instant(90)), source: "supplier" },
      askedButUnavailable: { events: 0, quantityRequested: 0 },
      trust: { state: "trusted", reason: null, salesLowerStock: false, lastCountedAt: expect.any(String) },
    });
  });

  it("each row's window is its own store's calendar", async () => {
    if (skip()) return;
    const row = find(await full(), SUSP_STOCK, S_SUSP);
    expect(row.storeStatus).toBe("inactive");
    expect(row.window).toEqual({ from: await scalar(day(AUCKLAND, 60)), to: await scalar(day(AUCKLAND, 0)) });
  });

  it("names the stores it could not judge, so an empty list is never read as 'everything sells'", async () => {
    if (skip()) return;
    const expected = [
      { storeId: S_SILENT, storeName: "RTV-143 rtv143-silent", reason: "no_sales_in_window" },
      { storeId: S_NEW, storeName: "RTV-143 rtv143-new", reason: "opened_recently" },
    ];
    expect((await full()).storesNotEvaluated).toEqual(expected);
    for (const store of expected) {
      const one = ok(await get(SES_OWNER_ALL, `?store_id=${store.storeId}`));
      expect(one.rows).toEqual([]);
      expect(one.nextCursor).toBeNull();
      expect(one.storesNotEvaluated).toEqual([store]);
    }
  });
});

describe("RTV-143 consoleListNotSellingStock — arrivals", () => {
  it("names the last arrival and its kind; a pair with none is listed with null", async () => {
    if (skip()) return;
    const body = await full();
    expect(find(body, ERP_SUPPLIER).lastArrival).toEqual({ at: await wire(instant(100)), source: "supplier" });
    expect(find(body, TRANSFER).lastArrival).toEqual({ at: await wire(instant(80)), source: "transfer" });
    expect(find(body, MANUAL).lastArrival).toEqual({ at: await wire(instant(70)), source: "manual_entry" });
    expect(find(body, NO_ARRIVAL).lastArrival).toBeNull();
  });

  it("a recent supplier receipt, ERPNext receipt, transfer in, ERPNext manufacture or manual inbound entry takes the pair off", async () => {
    if (skip()) return;
    const body = await full();
    for (const id of [NEW_SUPPLIER, NEW_ERP, NEW_TRANSFER, NEW_MANUAL, NEW_MADE]) expect(listed(body, id)).toBe(false);
  });

  it("an arrival ERPNext cancelled, and a cancelling entry, are not arrivals", async () => {
    if (skip()) return;
    const body = await full();
    expect(find(body, CANCELLED)).toEqual(
      expect.objectContaining({ sellableOnHand: "10.0000", lastArrival: { at: await wire(instant(90)), source: "supplier" } }),
    );
    expect(find(body, REVERSED_OUT)).toEqual(expect.objectContaining({ sellableOnHand: "5.0000", lastArrival: null }));
  });

  it("customer returns, voids and corrections are not arrivals", async () => {
    if (skip()) return;
    expect(find(await full(), NOT_ARRIVALS)).toEqual(expect.objectContaining({ sellableOnHand: "8.0000", lastArrival: null }));
  });

  it("'before the window' is the store's local day, for the arrival and for the first record", async () => {
    if (skip()) return;
    const body = await full();
    expect(listed(body, ARRIVED_D60)).toBe(false);
    expect(listed(body, ARRIVED_D61)).toBe(true);
    expect(listed(body, RECORDED_D60)).toBe(false);
    expect(listed(body, RECORDED_D61)).toBe(true);
  });

  it("a pair first recorded yesterday is not listed, however old the date written on it", async () => {
    if (skip()) return;
    expect(listed(await full(), RECORDED_YESTERDAY)).toBe(false);
  });
});

describe("RTV-143 consoleListNotSellingStock — sales", () => {
  it("counts the whole window, both its ends, today included, and not the day before it", async () => {
    if (skip()) return;
    const body = await full();
    expect(listed(body, SOLD_D60)).toBe(false);
    expect(listed(body, SOLD_D1)).toBe(false);
    expect(listed(body, SOLD_TODAY)).toBe(false);
    expect(listed(body, SOLD_BEFORE)).toBe(true);
    expect(listed(body, SELLS)).toBe(false);
  });

  it("nets returns and excludes voided sales", async () => {
    if (skip()) return;
    const body = await full();
    expect(find(body, RETURNS_ONLY)).toEqual(expect.objectContaining({ unitsSold: "-2.0000", salesState: "no_sale" }));
    expect(find(body, RETURNED_ALL)).toEqual(expect.objectContaining({ unitsSold: "0.0000", salesState: "no_sale" }));
    expect(find(body, VOIDED)).toEqual(expect.objectContaining({ unitsSold: "0.0000", unitMismatchLines: 0 }));
  });

  it("a sale in another unit does not take the pair off: it reads cannot_tell, and is never summed", async () => {
    if (skip()) return;
    const body = await full();
    expect(find(body, OTHER_UNIT)).toEqual(
      expect.objectContaining({ salesState: "cannot_tell", unitsSold: "0.0000", unitMismatchLines: 1, stockingUnit: "ea" }),
    );
    // A net sale in the stocking unit takes it off, whatever else was sold.
    expect(listed(body, UNIT_AND_SOLD)).toBe(false);
  });

  it("needs a line of ANOTHER product in the store", async () => {
    if (skip()) return;
    const body = await full();
    expect(listed(body, SOLO, S_SOLO)).toBe(false);
    expect(listed(body, SOLO_OTHER, S_SOLO)).toBe(true);
  });

  it("is per store: a product that sells at one store is listed where it does not", async () => {
    if (skip()) return;
    const body = await full();
    expect(listed(body, SELLS, STORE_A_X)).toBe(false);
    expect(listed(body, SELLS, STORE_A_Y)).toBe(true);
  });

  it("two names for one piece are one unit: a sale in 'unit' takes a product stocked in 'ea' off the list", async () => {
    if (skip()) return;
    expect(listed(await full(), SOLD_AS_UNIT)).toBe(false);
  });

  it("counts the sale lines of the stocking unit, so sold and fully returned reads apart from never sold", async () => {
    if (skip()) return;
    const body = await full();
    expect(find(body, PIECE_RETURNED)).toEqual(
      expect.objectContaining({ salesState: "no_sale", unitsSold: "0.0000", soldLines: 2, unitMismatchLines: 0 }),
    );
    expect(find(body, RETURNED_ALL).soldLines).toBe(1);
    // A voided sale, a sale before the window and a line in another unit are not counted.
    for (const id of [VOIDED, RETURNS_ONLY, OTHER_UNIT, NO_ARRIVAL]) expect(find(body, id).soldLines).toBe(0);
  });

  it("a sale dated tomorrow counts as a sale, and the reported window still ends today", async () => {
    if (skip()) return;
    const body = await full();
    expect(listed(body, SOLD_TOMORROW)).toBe(false);
    expect(find(body, SUPPLIER).window.to).toBe(await scalar(day(CAIRO, 0)));
  });

  it("shows the lost demand of the window beside the row", async () => {
    if (skip()) return;
    expect(find(await full(), ASKED).askedButUnavailable).toEqual({ events: 3, quantityRequested: 14 });
  });
});

describe("RTV-143 consoleListNotSellingStock — stock, catalogue and trust", () => {
  it("lists no zero, negative or unsellable stock", async () => {
    if (skip()) return;
    const body = await full();
    for (const id of [ZERO, NEGATIVE, DAMAGED_ONLY]) expect(listed(body, id)).toBe(false);
  });

  it.each([
    ["a customer return", BACK_BY_RETURN],
    ["a manual adjustment", BACK_BY_ADJUSTMENT],
    ["damaged stock moved back to sellable", BACK_FROM_DAMAGED],
  ])("sold out before the window and back in stock by %s: not listed", async (_how, id) => {
    if (skip()) return;
    expect(listed(await full(), id)).toBe(false);
  });

  it("'in stock when the window started' is measured at the store's local midnight", async () => {
    if (skip()) return;
    const body = await full();
    expect(listed(body, GONE_ON_D60)).toBe(true);
    expect(listed(body, GONE_ON_D61)).toBe(false);
  });

  it("lists withdrawn products that hold stock, and says how they are withdrawn", async () => {
    if (skip()) return;
    const body = await full();
    expect(find(body, RETIRED).catalogStatus).toBe("retired");
    expect(find(body, INACTIVE).catalogStatus).toBe("inactive");
    expect(find(body, NOT_AT_STORE).catalogStatus).toBe("not_at_store");
    expect(find(body, OVERRIDE_RETIRED).catalogStatus).toBe("active");
  });

  it("carries the trust of each figure: never counted and batch tracked are not trusted", async () => {
    if (skip()) return;
    const body = await full();
    expect(find(body, SUPPLIER).trust.state).toBe("trusted");
    expect(find(body, NEVER_COUNTED).trust).toEqual(
      expect.objectContaining({ state: "not_trusted", reason: "never_counted", lastCountedAt: null }),
    );
    expect(find(body, BATCH)).toEqual(
      expect.objectContaining({
        trackingMode: "batch",
        trust: expect.objectContaining({ state: "not_trusted", reason: "tracked_product" }),
      }),
    );
  });
});

describe("RTV-143 consoleListNotSellingStock — paging", () => {
  it.each([1, 2, 3, 7])("walks the same order %i rows at a time, through ties and a microsecond", async (limit) => {
    if (skip()) return;
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: string = `?limit=${limit}${cursor === null ? "" : `&cursor=${cursor}`}`;
      const body = ok(await get(SES_OWNER_ALL, query));
      seen.push(...pairsOf(body));
      expect(body.rows.length).toBeLessThanOrEqual(limit);
      expect(body.storesNotEvaluated).toHaveLength(2);
      cursor = body.nextCursor;
      pages += 1;
    } while (cursor !== null && pages <= LISTED.length);
    expect(seen).toEqual(expectedPairs());
    expect(pages).toBe(Math.ceil(LISTED.length / limit));
  });

  it("refuses a cursor issued for another query, and a forged one", async () => {
    if (skip()) return;
    const first = ok(await get(SES_OWNER_ALL, "?limit=2"));
    expect(first.nextCursor).not.toBeNull();
    refused(await get(SES_OWNER_ALL, `?limit=2&store_id=${STORE_A_X}&cursor=${first.nextCursor}`), 400, "validation_error");
    refused(await get(SES_OWNER_ALL, "?cursor=abc"), 400, "validation_error");
  });
});

describe("RTV-143 consoleListNotSellingStock — scope and isolation", () => {
  it("never lists another tenant", async () => {
    if (skip()) return;
    const body = await full();
    expect(body.rows.some((r) => r.storeId === STORE_B_X || r.productId === PB)).toBe(false);
  });

  it("a store_manager reads only its stores (X + Y), and its active store when narrowed (Y)", async () => {
    if (skip()) return;
    const manager = await full(SES_MANAGER);
    expect(pairsOf(manager)).toEqual(expectedPairs((s) => s === STORE_A_X || s === STORE_A_Y));
    expect(manager.storesNotEvaluated).toEqual([]);
    expect(pairsOf(await full(SES_MANAGER_ACTIVE))).toEqual(expectedPairs((s) => s === STORE_A_Y));
    notFound(await get(SES_MANAGER, `?store_id=${S_SOLO}`));
    notFound(await get(SES_MANAGER_ACTIVE, `?store_id=${STORE_A_X}`));
  });

  it("a specific tenant_admin reads only its granted store; store_id narrows the owner", async () => {
    if (skip()) return;
    expect(pairsOf(await full(SES_ADMIN_SPEC))).toEqual(expectedPairs((s) => s === STORE_A_X));
    expect(pairsOf(ok(await get(SES_OWNER_ALL, `?limit=100&store_id=${STORE_A_Y.toUpperCase()}`)))).toEqual(
      expectedPairs((s) => s === STORE_A_Y),
    );
    notFound(await get(SES_ADMIN_SPEC, `?store_id=${STORE_A_Y}`));
  });

  it("an empty scope lists nothing", async () => {
    if (skip()) return;
    const body = ok(await get(SES_ADMIN_EMPTY));
    expect(body).toEqual(expect.objectContaining({ rows: [], nextCursor: null, storesNotEvaluated: [] }));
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
    notFound(await get(SES_STAFF, "?limit=0"));
    const bearer = await request(app!.getHttpServer()).get(PATH).set("Authorization", `Bearer ${DASHBOARD_TOKEN}`);
    expect(bearer.status).toBe(401);
    expect((await request(app!.getHttpServer()).get(PATH)).status).toBe(401);
  });
});

describe("RTV-143 consoleListNotSellingStock — query validation", () => {
  it.each([
    ["?limit=0"],
    ["?limit=101"],
    ["?limit=1.5"],
    ["?limit=5&limit=6"],
    ["?store_id=not-a-uuid"],
    [`?store_id=${STORE_A_X}&store_id=${STORE_A_Y}`],
    ["?cursor=not%20opaque"],
    ["?days=30"],
    ["?unknown=1"],
  ])("%s → 400 validation_error", async (query) => {
    if (skip()) return;
    refused(await get(SES_OWNER_ALL, query), 400, "validation_error");
  });
});
