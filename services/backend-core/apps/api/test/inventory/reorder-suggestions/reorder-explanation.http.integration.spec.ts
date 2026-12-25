/**
 * RTV-54 — why a product is running out, and whether its stock figure can be trusted (`consoleGetReorderExplanation`),
 * over HTTP against real Postgres (every migration, the NOBYPASSRLS `app_test` pool), the real guards and the real ports.
 * Sale, void and return movements are written by the production writers on the RLS pool; counts, sales and till reports
 * are seeded rows, so each case can place them in time.
 *
 * Timeline of a case unless it says otherwise: stock 10 arrives 40 days ago, the count is 2 days ago (`COUNT`), what
 * follows is 1 day ago. Every case has its own product, so no case sees another's rows. The headline case is the first.
 */
import "reflect-metadata";

import { runWithTenantContext, writeReturnEffects, writeSaleLineEffects, writeVoidEffects } from "@data-pulse-2/db";
import { Module, type INestApplication } from "@nestjs/common";
import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import request from "supertest";

import type { MembershipRepository } from "../../../src/context/membership.repository";
import { InventoryErpStockGapsModule } from "../../../src/erp-sync/inventory-erp-stock-gaps.module";
import { CountSessionsService, type CountCaller } from "../../../src/inventory/count-sessions/count-sessions.service";
import { ConsoleReorderSuggestionsModule } from "../../../src/inventory/reorder-suggestions/reorder-suggestions.module";
import { ConsoleReorderSuggestionsService } from "../../../src/inventory/reorder-suggestions/reorder-suggestions.service";
import { StockTrustService } from "../../../src/inventory/stock-trust/stock-trust.service";
import { StockCountService } from "../../../src/inventory/stock-count.service";
import { InventoryPurchaseDatesModule } from "../../../src/purchasing/inventory-purchase-dates.module";
import { InventoryOpenQuarantineModule } from "../../../src/sales/inventory-open-quarantine.module";
import { InventorySalesHistoryModule } from "../../../src/sales/inventory-sales-history.module";
import { inventoryCountSales } from "../../../src/sales/count-sales";
import { inventoryOpenQuarantine } from "../../../src/sales/quarantine/open-quarantine-devices";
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
import { DASHBOARD_TOKEN, SES_MANAGER, SES_MANAGER_ACTIVE, SES_STAFF } from "../../console-sales/__support__/console-sales-fixture";
import { switchWriteOffCheckOff } from "../__support__/write-off-limit";
import { inventoryStoreDirectory, reportSiteZone } from "../count-sessions/__support__/seed-site-zone";

const CONTRACT_ID = "reorder-suggestions";
const LIST = "/api/v1/inventory/reorder-suggestions";
const uuid = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const ACTOR = uuid("5400e001");
const APPROVER = uuid("5400e002");
const TILL = uuid("5400de01");
/** No summer time: a count cannot be cut in an hour that repeats (RTV-44). */
const STORE_ZONE = "Africa/Johannesburg";
const COUNT = "2 days";

interface Explanation {
  storeId: string;
  productId: string;
  sellableOnHand: string | null;
  trust: { state: string; reason: string | null; salesLowerStock: boolean; lastCountedAt: string | null };
  coverState: string;
  daysOfCover: string | null;
  coveredDays: number;
  unitsSold: string;
  velocityPerDay: string;
  unitMismatchLines: number;
  paceChange: null | Record<"last7Days" | "previous21Days", { unitsSold: string; velocityPerDay: string }>;
  movements: { kind: string; quantity: string; count: number }[];
  lastDelivery: null | { at: string; quantity: string; source: string };
  causes: { code: string; quantity: string | null }[];
}

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let seq = 0;
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
/** The reasons a list row was compared for. */
const reasonsSeenInList = new Set<string>();
let explanationSchema: ValidateFunction;
let errorSchema: ValidateFunction;

const id = (): string => uuid(`5400${(++seq).toString(16).padStart(8, "0")}`);
const sql = (text: string, values: unknown[] = []) => env!.admin.query(text, values);
const inTenant = <T>(fn: Parameters<typeof runWithTenantContext<T>>[2]): Promise<T> =>
  runWithTenantContext(env!.app, { tenantId: TENANT_A, isPlatformAdmin: false }, fn);

async function product(tracking = "none"): Promise<string> {
  const p = id();
  await sql(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, is_active, tracking_mode, created_by, updated_by)
     VALUES ($1::uuid, $2, 'RTV54 ' || $1::uuid::text, 'standard', true, $3, $4, $4)`,
    [p, TENANT_A, tracking, ACTOR],
  );
  return p;
}

interface MoveOptions {
  /** How long ago the movement happened; the server learned of it then too, unless `learned` says otherwise. */
  readonly ago?: string;
  readonly learned?: string;
  readonly type?: string;
  readonly event?: string;
  readonly status?: string;
  readonly store?: string;
  /** The stock count a `count_correction` belongs to. */
  readonly count?: string;
  readonly id?: string;
  /** The document or ERPNext row of `event`; by default none that exists. */
  readonly ref?: string;
}
async function move(p: string, quantity: string, o: MoveOptions = {}): Promise<string> {
  const m = o.id ?? id();
  await sql(
    `INSERT INTO stock_movements (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, occurred_at,
                                  received_at, created_by, origin, event_type, event_ref_id, stock_location_id, inventory_status, stock_count_id)
     SELECT $1::uuid, $2::uuid, $3::uuid, $4, $5::numeric, 'ea', $6, now() - $7::interval, now() - $8::interval, $9,
            CASE WHEN $10 LIKE 'erp\\_%' THEN 'erp_external' ELSE 'retail' END, $10, CASE WHEN $10::text IS NOT NULL THEN COALESCE($13::uuid, $1::uuid) END,
            (SELECT id FROM stock_locations WHERE store_id = $3::uuid AND kind = 'primary'), $11, $12`,
    [m, TENANT_A, o.store ?? STORE_A_X, o.type ?? (quantity.startsWith("-") ? "outbound" : "inbound"), quantity, p, o.ago ?? "1 day",
      o.learned ?? o.ago ?? "1 day", ACTOR, o.event ?? null, o.status ?? "sellable", o.count ?? null,
      o.ref ?? null],
  );
  return m;
}

const DOCUMENT_COLUMNS = "tenant_id, store_id, supplier_id, supplier_name, currency_code, total_cost, created_by, business_date, id";
/** `$5`: how long ago the business date is, on the store's calendar. */
const DOCUMENT_VALUES = `$1, $2, $3::uuid, 'S', 'EGP', 0, $4, (now() AT TIME ZONE '${STORE_ZONE}' - $5::interval)::date, $6::uuid`;
/** Goods received from a supplier (`quantity` above zero) or returned to one, dated `dated` ago and entered `entered` ago. */
async function purchase(p: string, quantity: string, dated: string, entered = "1 day"): Promise<void> {
  const [supplier, receipt, returned] = [id(), id(), id()];
  await sql(`INSERT INTO suppliers (id, tenant_id, name, created_by) VALUES ($1::uuid, $2, $1::uuid::text, $3)`, [supplier, TENANT_A, ACTOR]);
  const values = (document: string, day: string) => [TENANT_A, STORE_A_X, supplier, ACTOR, day, document];
  const outward = quantity.startsWith("-");
  await sql(`INSERT INTO goods_receipts (${DOCUMENT_COLUMNS}) VALUES (${DOCUMENT_VALUES})`, values(receipt, outward ? "50 days" : dated));
  if (outward) {
    await sql(`INSERT INTO supplier_returns (${DOCUMENT_COLUMNS}, receipt_id, reason) VALUES (${DOCUMENT_VALUES}, $7::uuid, 'damaged')`, [
      ...values(returned, dated),
      receipt,
    ]);
  }
  await move(p, quantity, { ago: entered, event: outward ? "purchase_return" : "purchase_receipt", ref: outward ? returned : receipt });
}

/** An immediate stock count that saw every movement received by then: `recorded` is when the server got it, `at` the time its author gave. */
async function legacyCount(p: string, counted: string, o: { recorded?: string; at?: string; store?: string } = {}): Promise<string> {
  const c = id();
  await sql(
    `INSERT INTO stock_counts (id, tenant_id, store_id, tenant_product_ref, counted_quantity, derived_on_hand_at_count, stocking_unit,
                               counted_at, created_at, created_by)
     VALUES ($1::uuid, $2, $3::uuid, $4::uuid, $5::numeric,
             (SELECT COALESCE(sum(m.quantity), 0) FROM stock_movements m
               WHERE m.store_id = $3::uuid AND m.tenant_product_ref = $4::uuid AND m.received_at <= now() - $7::interval),
             'ea', now() - $6::interval, now() - $7::interval, $8)`,
    [c, TENANT_A, o.store ?? STORE_A_X, p, counted, o.at ?? o.recorded ?? COUNT, o.recorded ?? COUNT, ACTOR],
  );
  return c;
}

/**
 * A Count Session of one product whose cut sees exactly the movements committed so far. No correction (zero variance).
 * `observed`: when each position was counted, the sellable one first; by default once, 40 minutes after the cut.
 */
async function sessionCount(
  p: string,
  o: { cut?: string; observed?: readonly string[]; submitted?: string; state?: string; refusal?: string } = {},
): Promise<string> {
  const s = id();
  const state = o.state ?? "confirmed";
  await sql(
    `INSERT INTO count_sessions (id, tenant_id, store_id, state, scope_product_ids, opened_by, cut_at, cut_watermark, cut_taken_by,
                                 cut_snapshot, submitted_by, submitted_at, submit_snapshot, approved_by, approved_at,
                                 approval_policy, self_approved)
     VALUES ($1::uuid, $2, $3, $4, ARRAY[$5::uuid], $6, now() - $7::interval, 'w', $6, pg_current_snapshot(), $6, now() - $8::interval,
             pg_current_snapshot(),
             CASE WHEN $4 <> 'submitted' THEN $6::uuid END, CASE WHEN $4 <> 'submitted' THEN now() - $8::interval END,
             CASE WHEN $4 <> 'submitted' THEN 'strict_separation' END, CASE WHEN $4 <> 'submitted' THEN false END)`,
    [s, TENANT_A, STORE_A_X, state, p, ACTOR, o.cut ?? COUNT, o.submitted ?? "47 hours"],
  );
  await sql(
    `INSERT INTO count_session_lines (session_id, tenant_id, store_id, tenant_product_ref, stocking_unit, expected_total, refusal_code)
     VALUES ($1::uuid, $2, $3, $4, 'ea', 10, $5)`,
    [s, TENANT_A, STORE_A_X, p, o.refusal ?? null],
  );
  for (const [i, ago] of (o.observed ?? [o.submitted ?? "2840 minutes"]).entries()) {
    await observation(s, p, ago, i === 0 ? "sellable" : "damaged");
  }
  return s;
}
async function observation(session: string, p: string, ago: string, status = "sellable"): Promise<void> {
  await sql(
    `INSERT INTO count_observations (id, session_id, tenant_id, store_id, tenant_product_ref, location_id, inventory_status,
                                     counted_quantity, stocking_unit, counted_by, counted_at)
     SELECT $1::uuid, $2, $3, $4::uuid, $5, l.id, $6, CASE WHEN $6 = 'sellable' THEN 10 ELSE 0 END, 'ea', $7, now() - $8::interval
       FROM stock_locations l WHERE l.store_id = $4::uuid AND l.kind = 'primary'`,
    [id(), session, TENANT_A, STORE_A_X, p, status, ACTOR, ago],
  );
}

/** Session `s` found movement `late` after its cut and took it back out of the figure with `comp` (RT-1424). */
async function compensate(s: string, p: string, late: string, correction: string, comp: string): Promise<void> {
  await sql(
    `INSERT INTO count_late_event_findings (id, tenant_id, store_id, session_id, tenant_product_ref, assessment, quantity, event_type,
                                            event_reference, source_system, external_id, effect_id, oversell_risk, erp_stamp, detected_in_state)
     VALUES ($1::uuid, $2, $3, $4, $5, 'overstated', 2, 'sale', 'r', 'pos', 'x', $6, true, now(), 'confirmed')`,
    [id(), TENANT_A, STORE_A_X, s, p, late],
  );
  await sql(
    `INSERT INTO count_late_compensations (id, tenant_id, store_id, session_id, tenant_product_ref, late_effect_id, count_effect_id,
                                           compensation_effect_id, quantity, absorbing_document_ref, reason, approved_by,
                                           idempotency_key, evidence)
     VALUES ($1::uuid, $2, $3, $4, $5, $6::uuid, $7, $9, 2, '{"doctype":"Stock Reconciliation","name":"x"}', 'r', $8,
             md5($6::uuid::text) || md5($6::uuid::text), '{}')`,
    [id(), TENANT_A, STORE_A_X, s, p, late, correction, ACTOR, comp],
  );
}
/** The stock count a session wrote for its corrections, recorded `recorded` ago. */
async function countOf(s: string, p: string, recorded = "47 hours"): Promise<string> {
  const c = await legacyCount(p, "10", { recorded });
  await sql(`UPDATE count_session_lines SET stock_count_id = $2 WHERE session_id = $1`, [s, c]);
  return c;
}

interface SaleOptions {
  readonly ago?: string;
  readonly learned?: string;
  readonly unit?: string;
  /** Business day, whole days before the store's today; default the day of `ago`. */
  readonly day?: number;
  readonly store?: string;
  /** When it was paid, for a sale its till finished later. */
  readonly paid?: string;
  readonly till?: string;
}
interface Sale {
  readonly saleId: string;
  readonly lineId: string;
}
async function sale(p: string | null, quantity: string, o: SaleOptions = {}): Promise<Sale> {
  const saleId = id();
  const lineId = id();
  await sql(
    `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, received_at, business_date, source_system,
                        external_id, payload_hash, created_by, receipt_settled_at, receipt_sale_number, receipt_terminal_label,
                        receipt_branch_name, receipt_branch_address, receipt_tax_registration_id, device_id)
     SELECT $1::uuid, $2::uuid, $3::uuid, 'USD', 1, now() - $4::interval, now() - $5::interval,
            COALESCE((now() AT TIME ZONE '${STORE_ZONE}')::date - $6::int, ((now() - $4::interval) AT TIME ZONE '${STORE_ZONE}')::date),
            'rtv54', $1::uuid::text, 'h', $7, now() - $8::interval, $9::text, $9, $9, $9, $9, $10`,
    [saleId, TENANT_A, o.store ?? STORE_A_X, o.ago ?? "1 day", o.learned ?? o.ago ?? "1 day", o.day ?? null, ACTOR, o.paid ?? null, o.paid && "x", o.till ?? null],
  );
  await sql(
    `INSERT INTO sale_lines (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount, tax_amount,
                             unit, tenant_product_ref)
     VALUES ($1::uuid, $2, $3, $4, 'line', 1, 'USD', $5::numeric, 1, 0, $6, $7)`,
    [lineId, saleId, TENANT_A, o.store ?? STORE_A_X, quantity, o.unit ?? "ea", p],
  );
  return { saleId, lineId };
}
const drain = (s: Sale) => inTenant((c) => writeSaleLineEffects(c, { tenantId: TENANT_A, storeId: STORE_A_X, saleId: s.saleId }));

/** A void received `learned` ago; its movements are written when `write`, by the production writer. */
async function voidSale(s: Sale, o: { learned?: string; write?: boolean } = {}): Promise<void> {
  const voidId = id();
  await sql(
    `INSERT INTO sale_voids (id, sale_id, tenant_id, store_id, voided_at, created_at, business_date, source_system, external_id,
                             payload_hash, created_by)
     VALUES ($1::uuid, $2, $3, $4, now() - $5::interval, now() - $5::interval, (now() AT TIME ZONE '${STORE_ZONE}')::date, 'rtv54', $1::uuid::text, 'h', $6)`,
    [voidId, s.saleId, TENANT_A, STORE_A_X, o.learned ?? "1 hour", ACTOR],
  );
  if (o.write !== false) {
    await inTenant((c) => writeVoidEffects(c, { tenantId: TENANT_A, storeId: STORE_A_X, saleId: s.saleId, voidId }));
  }
}
async function returnLine(s: Sale, quantity: string, o: { learned?: string; write?: boolean } = {}): Promise<void> {
  const returnId = id();
  await sql(
    `INSERT INTO sale_returns (id, sale_id, tenant_id, store_id, return_seq, returned_at, created_at, business_date, currency_code,
                               return_total, source_system, external_id, payload_hash, created_by)
     VALUES ($1::uuid, $2, $3, $4, 1, now() - $5::interval, now() - $5::interval, (now() AT TIME ZONE '${STORE_ZONE}')::date - 1, 'USD', 1, 'rtv54',
             $1::uuid::text, 'h', $6)`,
    [returnId, s.saleId, TENANT_A, STORE_A_X, o.learned ?? "1 hour", ACTOR],
  );
  await sql(
    `INSERT INTO sale_return_lines (id, return_id, sale_line_id, tenant_id, store_id, quantity, line_amount, returned_quantity_after)
     VALUES ($1::uuid, $2, $3, $4, $5, $6::numeric, 1, $6::numeric)`,
    [id(), returnId, s.lineId, TENANT_A, STORE_A_X, quantity],
  );
  if (o.write !== false) {
    await inTenant((c) =>
      writeReturnEffects(c, {
        tenantId: TENANT_A,
        storeId: STORE_A_X,
        saleId: s.saleId,
        returnId,
        resolveLandingStatus: () => Promise.resolve("sellable"),
      }),
    );
  }
}

/** Turn the tenant's sale-effects switch on (as of `ago`) or off (null). */
async function switchSales(ago: string | null): Promise<void> {
  await sql(
    `INSERT INTO tenant_inventory_settings (tenant_id, sale_effects_activated_at, sale_effects_activated_by, updated_by)
     VALUES ($1, now() - $2::interval, CASE WHEN $2::text IS NOT NULL THEN $3::uuid END, $3)
     ON CONFLICT (tenant_id) DO UPDATE SET sale_effects_activated_at = EXCLUDED.sale_effects_activated_at,
                                           sale_effects_activated_by = EXCLUDED.sale_effects_activated_by`,
    [TENANT_A, ago, ACTOR],
  );
}

async function heldSale(o: { body: unknown; occurred: string | null; state?: string }): Promise<void> {
  await sql(
    `INSERT INTO sale_quarantine_items (id, tenant_id, store_id, device_id, source_system, external_id, idempotency_key, reason_kind,
                                        till_http_status, till_recorded_at, received_at, sale_body, facts_digest, summary_occurred_at,
                                        state, resolved_at, write_off_note)
     VALUES ($1::uuid, $2, $3, $4, 'pos', $1::uuid::text, 'rtv54-idempotency-key', 'refused', 422, now(), now(), $5::jsonb, repeat('a', 64),
             now() - $6::interval, $7, CASE WHEN $7 <> 'open' THEN now() END, CASE WHEN $7 = 'written-off' THEN 'n' END)`,
    [id(), TENANT_A, STORE_A_X, TILL, JSON.stringify(o.body), o.occurred, o.state ?? "open"],
  );
}

const TILL_QUEUES = [
  "sale_queue_pending",
  "sale_queue_dead_letter",
  "sale_queue_held",
  "void_queue_pending",
  "void_queue_held",
  "return_queue_pending",
  "return_queue_held",
] as const;

/** The till's last beat: every queue empty, except what `counts` says. */
async function tillReport(counts: Readonly<Record<string, number>> = {}, seen = "0 seconds"): Promise<void> {
  const columns = { ...Object.fromEntries(TILL_QUEUES.map((c) => [c, 0])), ...counts };
  const names = Object.keys(columns);
  await sql(
    `INSERT INTO device_health (device_id, tenant_id, last_seen_at, ${names.join(", ")})
     VALUES ($1, $2, now() - $3::interval, ${names.map((_, i) => `$${i + 4}`).join(", ")})
     ON CONFLICT (device_id) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at, ${names.map((n) => `${n} = EXCLUDED.${n}`).join(", ")}`,
    [TILL, TENANT_A, seen, ...Object.values(columns)],
  );
}

interface ErpRow {
  readonly item?: string;
  readonly quantity?: string;
  readonly voucher?: string;
  /** What the import made of it; refused for its unit by default. */
  readonly outcome?: "finding" | "covered" | "retail_provenance";
  readonly kind?: string;
}
/** An ERPNext stock row created `ago` that wrote no movement. `p` null: its product was not looked up. */
async function erpRow(p: string | null, ago: string, o: ErpRow = {}): Promise<void> {
  const [map, run, page, row] = [id(), id(), id(), id()];
  const ref = `RTV54 ${map}`;
  await sql(`UPDATE erpnext_warehouse_map SET retired_at = now() WHERE store_id = $1 AND retired_at IS NULL`, [STORE_A_X]);
  await sql(`INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref) VALUES ($1::uuid, $2, $3, 'stock', $4)`, [
    map, TENANT_A, STORE_A_X, ref,
  ]);
  await sql(
    `INSERT INTO erp_stock_import_runs (id, tenant_id, store_id, warehouse_map_id, erpnext_warehouse_ref, status, settle_seconds,
                                        overlap_seconds, ended_at)
     VALUES ($1::uuid, $2, $3, $4, $5, 'completed', 0, 0, now())`,
    [run, TENANT_A, STORE_A_X, map, ref],
  );
  await sql(`INSERT INTO erp_stock_import_pages (id, tenant_id, run_id, page_seq, max_rows) VALUES ($1::uuid, $2, $3, 1, 100)`, [page, TENANT_A, run]);
  await sql(
    `INSERT INTO erp_stock_import_rows (id, tenant_id, store_id, page_id, erpnext_warehouse_ref, ledger_entry_ref, entry_index,
                                        voucher_type, voucher_no, erpnext_item_ref, creation, is_cancelled, actual_qty, stock_uom,
                                        outcome, tenant_product_ref)
     VALUES ($1::uuid, $2, $3, $4, $5, $1::uuid::text, 0, 'Purchase Receipt', $8, $9, now() - $6::interval, false, $10::numeric, 'Box', $11, $7)`,
    [row, TENANT_A, STORE_A_X, page, ref, ago, p, o.voucher ?? row, o.item ?? "ITEM", o.quantity ?? "5", o.outcome ?? "finding"],
  );
  if (o.outcome !== undefined && o.outcome !== "finding") return;
  await sql(
    `INSERT INTO erp_stock_import_findings (id, tenant_id, store_id, page_id, row_id, erpnext_warehouse_ref, kind)
     VALUES ($1::uuid, $2, $3, $4, $5, $6, $7)`,
    [id(), TENANT_A, STORE_A_X, page, row, ref, o.kind ?? "uom_mismatch"],
  );
}
/** A movement imported from ERPNext, created there `created` ago and posted there `posted` ago (null: the import kept no date). */
async function importedErpRow(p: string, quantity: string, posted: string | null, created = "1 day"): Promise<void> {
  const [row, effect] = [id(), id()];
  const page = (await sql(`SELECT id FROM erp_stock_import_pages WHERE tenant_id = $1 LIMIT 1`, [TENANT_A])).rows[0] as { id: string };
  await move(p, quantity, { ago: created, event: "erp_procurement_receipt", ref: row, id: effect });
  await sql(
    `INSERT INTO erp_stock_import_rows (id, tenant_id, store_id, page_id, erpnext_warehouse_ref, ledger_entry_ref, entry_index,
                                        voucher_type, voucher_no, erpnext_item_ref, creation, is_cancelled, actual_qty, stock_uom,
                                        outcome, tenant_product_ref, effect_id, posting_date, posting_time)
     VALUES ($1::uuid, $2, $3, $4, 'W', $1::uuid::text, 0, 'Purchase Receipt', $1::uuid::text, 'ITEM', now() - $5::interval, false,
             $6::numeric, 'ea', 'imported', $7, $8, (now() AT TIME ZONE '${STORE_ZONE}' - $9::interval)::date,
             (now() AT TIME ZONE '${STORE_ZONE}' - $9::interval)::time)`,
    [row, TENANT_A, STORE_A_X, page.id, created, quantity, p, effect, posted],
  );
}
async function mapItem(p: string, item: string): Promise<void> {
  await sql(
    `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
     VALUES ($1::uuid, $2, $3, $4, 'confirmed', 'manual', $5, now())`,
    [id(), TENANT_A, p, item, ACTOR],
  );
}

const path = (p: string, store = STORE_A_X): string => `${LIST}/${p}/explanation?store_id=${store}`;
function get(session: string | null, url: string): request.Test {
  const req = request(app!.getHttpServer()).get(url);
  return session === null ? req : req.set("x-test-session", session);
}
/** Every row of the store's list, page by page. */
async function listed(store: string): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  let cursor: string | null = null;
  do {
    const res = await get(SES_OWNER_ALL, `${LIST}?limit=100&store_id=${store}${cursor === null ? "" : `&cursor=${cursor}`}`);
    if (res.status !== 200) throw new Error(`expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
    const body = res.body as { rows: Array<Record<string, unknown>>; nextCursor: string | null };
    rows.push(...body.rows);
    cursor = body.nextCursor;
  } while (cursor !== null);
  return rows;
}
async function explainOnly(p: string, store: string): Promise<Explanation> {
  const res = await get(SES_OWNER_ALL, path(p, store));
  if (res.status !== 200) throw new Error(`expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  expect(res.headers["cache-control"]).toBe("no-store");
  if (!explanationSchema(res.body)) throw new Error(`contract violation: ${JSON.stringify(explanationSchema.errors)}`);
  return res.body as Explanation;
}
/** Asks the list too: whatever a case sets up, a listed product reads there exactly as it is explained (RTV-61). */
async function explain(p: string, store = STORE_A_X): Promise<Explanation> {
  const body = await explainOnly(p, store);
  const row = (await listed(store)).find((r) => r["productId"] === p);
  if (row !== undefined) {
    const { trust, coverState, daysOfCover, sellableOnHand } = body;
    expect(row).toEqual(expect.objectContaining({ trust, coverState, daysOfCover, sellableOnHand }));
    if (body.trust.state !== "trusted") expect(row["suggestedQuantity"]).toBeNull();
    if (body.trust.reason !== null) reasonsSeenInList.add(body.trust.reason);
  }
  return body;
}
function refused(res: request.Response, status: number, code: string): void {
  if (res.status !== status) throw new Error(`expected ${status} ${code}, got ${res.status}: ${JSON.stringify(res.body)}`);
  if (!errorSchema(res.body)) throw new Error(`contract violation: ${JSON.stringify(errorSchema.errors)}`);
  expect((res.body as { error: { code: string } }).error.code).toBe(code);
}
async function expectReason(p: string, reason: string): Promise<Explanation> {
  const body = await explain(p);
  expect(body.trust).toEqual(expect.objectContaining({ state: "not_trusted", reason }));
  expect(body).toEqual(expect.objectContaining({ coverState: "unknown", daysOfCover: null }));
  return body;
}
async function expectTrusted(p: string): Promise<Explanation> {
  const body = await explain(p);
  expect(body.trust).toEqual(expect.objectContaining({ state: "trusted", reason: null }));
  return body;
}
/** A product with 10 in stock since 40 days ago and an immediate count of 10 at `COUNT`. */
async function counted(): Promise<string> {
  const p = await product();
  await move(p, "10", { ago: "40 days" });
  await legacyCount(p, "10");
  return p;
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
class ExplanationHarness {}

beforeAll(async () => {
  ajv.addSchema(contractDocument(allContracts(), CONTRACT_ID) as object, CONTRACT_ID);
  explanationSchema = ajv.getSchema(`${CONTRACT_ID}#/components/schemas/ReorderExplanation`)!;
  errorSchema = ajv.getSchema(`${CONTRACT_ID}#/components/schemas/Error`)!;
  env = await startPgEnv();
  await applyAllUpAndCreateAppRole(env);
  await seedConsoleCatalogFixture(env);
  await sql(`INSERT INTO users (id, email) VALUES ($1, 'rtv54-actor@example.test'), ($2, 'rtv54-approver@example.test')`, [ACTOR, APPROVER]);
  await sql(`UPDATE stores SET created_at = now() - interval '200 days', timezone = $2 WHERE tenant_id = $1`, [TENANT_A, STORE_ZONE]);
  await sql(
    `INSERT INTO devices (id, tenant_id, store_id, label, token_hash, expires_at)
     VALUES ($1::uuid, $2, $3, 'rtv54', decode(md5('rtv54'), 'hex'), now() + interval '1 year')`,
    [TILL, TENANT_A, STORE_A_X],
  );
  app = await bootScopedApp(env, ExplanationHarness, undefined, { authLookupPool: env.admin });
}, 240_000);

afterAll(async () => {
  if (app) await app.close();
  if (env) await stopPgEnv(env);
}, 60_000);

beforeEach(async () => {
  await switchSales("100 days");
  await sql(`DELETE FROM sale_quarantine_items WHERE store_id = $1`, [STORE_A_X]);
  await sql(`DELETE FROM device_health WHERE device_id = $1`, [TILL]);
});

describe("RTV-54 trust — the switch", () => {
  it("sales do not lower stock, and one was made since the count: not trusted, no days of cover", async () => {
    await switchSales(null);
    const p = await counted();
    await sale(p, "3");
    const body = await expectReason(p, "sales_do_not_lower_stock");
    expect(body.trust.salesLowerStock).toBe(false);
    expect(body.sellableOnHand).toBe("10.0000");
    expect(body.unitsSold).toBe("3.0000");
  });

  it("sales do not lower stock, but none was made since the count: trusted, and still says so", async () => {
    await switchSales(null);
    const p = await counted();
    await sale(p, "3", { ago: "3 days" });
    expect((await expectTrusted(p)).trust.salesLowerStock).toBe(false);
  });

  it("a sale made before the switch was turned on is not in stock", async () => {
    const p = await counted();
    await sale(p, "3");
    await switchSales("1 hour");
    await expectReason(p, "sales_not_in_stock");
  });
});

describe("RTV-54 trust — the count", () => {
  it("never counted is never trusted, with the switch on or off", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    expect((await expectReason(p, "never_counted")).trust.lastCountedAt).toBeNull();
    await switchSales(null);
    await expectReason(p, "never_counted");
  });

  it("another store's count does not count here", async () => {
    const p = await counted();
    await move(p, "4", { ago: "40 days", store: STORE_A_Y });
    expect((await explain(p, STORE_A_Y)).trust.reason).toBe("never_counted");
  });

  it("an immediate count is trusted while every later sale is in stock", async () => {
    const p = await counted();
    await drain(await sale(p, "3"));
    const body = await expectTrusted(p);
    expect(body.sellableOnHand).toBe("7.0000");
    expect(Date.parse(body.trust.lastCountedAt!)).toBeCloseTo(Date.now() - 48 * 3_600_000, -5);
  });

  it("a Count Session with no difference counts, though it wrote no movement", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    await sessionCount(p);
    await expectTrusted(p);
  });

  it("the stock count a session wrote is that session's count: its moment stays the cut", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    const s = await sessionCount(p);
    const c = await legacyCount(p, "10", { recorded: "47 hours" });
    await sql(`UPDATE count_session_lines SET stock_count_id = $2 WHERE session_id = $1`, [s, c]);
    await expectTrusted(p);
    // Between the cut and the submit: after the session's moment, before the row it wrote.
    await sale(p, "3", { ago: "2850 minutes" });
    await expectReason(p, "sales_not_in_stock");
  });

  it("an immediate count is never dated after it was recorded", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    await legacyCount(p, "10", { at: "1 hour", recorded: "2 days" });
    const counted = Date.parse((await explain(p)).trust.lastCountedAt!);
    expect(counted).toBeCloseTo(Date.now() - 48 * 3_600_000, -5);
  });

  it("a newer refused line is not applied; an older one no longer matters", async () => {
    const p = await counted();
    await sessionCount(p, { cut: "30 hours", submitted: "29 hours", state: "needs_attention", refusal: "count_line_unmapped" });
    await expectReason(p, "last_count_not_applied");
    const q = await product();
    await move(q, "10", { ago: "40 days" });
    await sessionCount(q, { cut: "5 days", submitted: "4 days", state: "needs_attention", refusal: "count_line_unmapped" });
    await expectReason(q, "last_count_not_applied");
    await legacyCount(q, "10");
    await expectTrusted(q);
  });

  it("a newer count waiting for approval, and an older one", async () => {
    const p = await counted();
    await sessionCount(p, { cut: "30 hours", submitted: "29 hours", state: "submitted" });
    await expectReason(p, "count_waiting_for_approval");
    await legacyCount(p, "10", { recorded: "2 hours" });
    await expectTrusted(p);
  });

  it("a batch product says it cannot be counted yet", async () => {
    const p = await product("batch");
    await move(p, "10");
    await expectReason(p, "tracked_product");
  });
});

describe("RTV-54 trust — sales, voids and returns that are not in stock", () => {
  it("a sale the server has not processed", async () => {
    const p = await counted();
    await sale(p, "3");
    await expectReason(p, "sales_not_in_stock");
  });

  it("a sale in another unit is skipped by the writer", async () => {
    const p = await counted();
    const s = await sale(p, "1", { unit: "box" });
    expect((await drain(s)).skipped).toHaveLength(1);
    await expectReason(p, "sales_not_in_stock");
  });

  it("a sale from before the count that never reached stock does not matter; an ad-hoc line never does", async () => {
    const p = await counted();
    await sale(p, "3", { ago: "3 days" });
    await sale(null, "5");
    await expectTrusted(p);
  });

  it("a line of quantity zero and another store's sale move nothing here", async () => {
    const p = await counted();
    await sale(p, "0");
    await sale(p, "3", { store: STORE_A_Y });
    await expectTrusted(p);
  });

  it("a later sale and its void: both in stock or neither is fine, one of them is not", async () => {
    const both = await counted();
    const s = await sale(both, "3");
    await drain(s);
    await voidSale(s);
    expect((await expectTrusted(both)).sellableOnHand).toBe("10.0000");

    const neither = await counted();
    await voidSale(await sale(neither, "3"), { write: false });
    await expectTrusted(neither);

    const one = await counted();
    const t = await sale(one, "3");
    await drain(t);
    await voidSale(t, { write: false });
    await expectReason(one, "sales_not_in_stock");
  });

  it("goods that came back after the count from a sale made before it", async () => {
    const missing = await counted();
    await voidSale(await sale(missing, "3", { ago: "3 days" }), { write: false });
    await expectReason(missing, "sales_not_in_stock");
    const written = await counted();
    await voidSale(await sale(written, "3", { ago: "3 days" }));
    expect((await expectTrusted(written)).sellableOnHand).toBe("13.0000");
  });

  it("a sale made before the count, learned after it and then voided, with the switch off", async () => {
    await switchSales(null);
    const p = await counted();
    await voidSale(await sale(p, "5", { ago: "3 days", learned: "1 day" }));
    await expectReason(p, "sales_do_not_lower_stock");
  });

  it("a return after the count", async () => {
    const missing = await counted();
    await returnLine(await sale(missing, "3", { ago: "3 days" }), "1", { write: false });
    await expectReason(missing, "sales_not_in_stock");
    const written = await counted();
    await returnLine(await sale(written, "3", { ago: "3 days" }), "1");
    expect((await expectTrusted(written)).sellableOnHand).toBe("11.0000");
    const before = await counted();
    await returnLine(await sale(before, "3", { ago: "4 days" }), "1", { write: false, learned: "3 days" });
    await expectTrusted(before);
  });

  it("goods that came back between a back-dated count and its recording", async () => {
    const late = { recorded: "2 days", at: "3 days" };
    for (const back of ["void", "return"] as const) {
      const p = await product();
      await move(p, "10", { ago: "40 days" });
      await legacyCount(p, "10", late);
      const s = await sale(p, "3", { ago: "4 days" });
      if (back === "void") await voidSale(s, { learned: "60 hours", write: false });
      else await returnLine(s, "1", { learned: "60 hours", write: false });
      await expectReason(p, "sales_not_in_stock");
    }
  });

  it("a voided sale in neither place is fine only when the goods were there to count", async () => {
    // Counted 2840 minutes ago. A sale before that took the goods off the shelf; its void brought them back uncounted.
    const away = await product();
    await move(away, "10", { ago: "40 days" });
    await sessionCount(away);
    await voidSale(await sale(away, "3", { ago: "2850 minutes" }), { write: false });
    await expectReason(away, "sales_not_in_stock");
    const there = await product();
    await move(there, "10", { ago: "40 days" });
    await sessionCount(there);
    await voidSale(await sale(there, "3", { ago: "2830 minutes" }), { write: false });
    await expectTrusted(there);
    // Between two positions' counts nobody can tell, so the void alone in stock is not enough.
    const between = await product();
    await move(between, "10", { ago: "40 days" });
    await sessionCount(between, { observed: ["2860 minutes", "2840 minutes"] });
    const s = await sale(between, "3", { ago: "2850 minutes" });
    await voidSale(s);
    await expectReason(between, "sales_not_in_stock");
  });

  it("checks every line when there are more than one page of them", async () => {
    const p = await counted();
    await sql(
      `WITH s AS (
         INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, received_at, business_date, source_system,
                            external_id, payload_hash, created_by)
         SELECT gen_random_uuid(), $1, $2, 'USD', 1, now() - interval '1 day', now() - interval '1 day', current_date - 1, 'rtv54-bulk',
                $3::uuid::text || g, 'h', $4 FROM generate_series(1, 4100) g RETURNING id)
       INSERT INTO sale_lines (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount, tax_amount,
                               unit, tenant_product_ref)
       SELECT gen_random_uuid(), s.id, $1, $2, 'line', 1, 'USD', 0.001, 1, 0, 'ea', $3::uuid FROM s`,
      [TENANT_A, STORE_A_X, p, ACTOR],
    );
    await sql(
      `INSERT INTO stock_movements (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, occurred_at,
                                    created_by, event_type, event_ref_id, sale_line_id, stock_location_id, inventory_status)
       SELECT gen_random_uuid(), l.tenant_id, l.store_id, 'outbound', -l.quantity, 'ea', l.tenant_product_ref, now() - interval '1 day',
              $2, 'sale', l.sale_id, l.id, (SELECT id FROM stock_locations WHERE store_id = l.store_id AND kind = 'primary'), 'sellable'
         FROM sale_lines l WHERE l.tenant_product_ref = $1`,
      [p, ACTOR],
    );
    await expectTrusted(p);
    // Remove the movement of the line that sorts last, so only the last page can find it.
    await sql(
      `DELETE FROM stock_movements WHERE sale_line_id = (SELECT max(id::text)::uuid FROM sale_lines WHERE tenant_product_ref = $1)`,
      [p],
    );
    await expectReason(p, "sales_not_in_stock");
  });
});

describe("RTV-54 trust — sales the server or a till holds back", () => {
  const body = (p: string) => ({ lines: [{ lineName: "x", tenantProductRef: p.toUpperCase() }] });

  it.each(["open", "written-off"])("an %s held sale that names the product", async (state) => {
    const p = await counted();
    const other = await counted();
    await heldSale({ body: body(p), occurred: "1 day", state });
    await expectReason(p, "sale_held_back");
    await expectTrusted(other);
  });

  it("a held sale from before the count does not matter; one with no time does", async () => {
    const p = await counted();
    await heldSale({ body: body(p), occurred: "3 days" });
    await expectTrusted(p);
    await heldSale({ body: body(p), occurred: null });
    await expectReason(p, "sale_held_back");
  });

  it("a held sale made after the cut, before the goods were counted", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    await sessionCount(p, { observed: ["2840 minutes", "2835 minutes"] });
    // Written off so that the count could be submitted: the goods had left the shelf when it was counted.
    await heldSale({ body: body(p), occurred: "2860 minutes" });
    const trust = (await expectTrusted(p)).trust;
    const counted = await sql(`SELECT min(counted_at) AS first FROM count_observations WHERE tenant_product_ref = $1`, [p]);
    expect(trust.lastCountedAt).toBe((counted.rows[0] as { first: Date }).first.toISOString());
    await heldSale({ body: body(p), occurred: "2838 minutes" });
    await expectReason(p, "sale_held_back");
  });

  it("a held sale whose lines cannot be read may hold any product", async () => {
    const p = await counted();
    await heldSale({ body: { lines: [{ lineName: "ad hoc" }] }, occurred: "1 day" });
    await expectTrusted(p);
    await heldSale({ body: { lines: ["?"] }, occurred: "1 day" });
    await expectReason(p, "sale_held_back");
    await sql(`DELETE FROM sale_quarantine_items WHERE store_id = $1`, [STORE_A_X]);
    await heldSale({ body: { lines: "?" }, occurred: "1 day" });
    await expectReason(p, "sale_held_back");
  });

  it.each(TILL_QUEUES)("a till that reports %s above zero; zero or a silent till is no reason", async (queue) => {
    const p = await counted();
    await expectTrusted(p);
    await tillReport();
    await expectTrusted(p);
    await tillReport({ [queue]: 1 });
    await expectReason(p, "sales_waiting_on_till");
  });

  it("a till last heard before the count reported only what was gone by then", async () => {
    const p = await counted();
    await tillReport({ sale_queue_pending: 1 }, "3 days");
    await expectTrusted(p);
    await tillReport({ sale_queue_pending: 1 }, "47 hours");
    await expectReason(p, "sales_waiting_on_till");
  });

  it("a till whose event numbers have a gap", async () => {
    const p = await counted();
    await tillReport({ device_seq_floor: 5, device_seq_last_issued: 5 });
    await expectTrusted(p);
    await tillReport({ device_seq_floor: 5, device_seq_last_issued: 6 });
    await expectReason(p, "sales_waiting_on_till");
  });
});

describe("RTV-54 trust — movements the count could not see", () => {
  it("an ERPNext row refused since the count; one created before it", async () => {
    const p = await counted();
    await erpRow(p, "3 days");
    await expectTrusted(p);
    await erpRow(p, "1 day");
    await expectReason(p, "erp_movement_not_in_stock");
  });

  it("an ERPNext row refused before its product was looked up counts for the product its Item maps to", async () => {
    const p = await counted();
    const other = await counted();
    const item = `ITEM ${p}`;
    const row = { item, quantity: "-5", kind: "unattributed_erp_movement" };
    await mapItem(other, `ITEM ${other}`);
    await erpRow(null, "1 day", row);
    await expectTrusted(p);
    // A suggested mapping nobody confirmed names no product yet.
    await sql(
      `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source)
       VALUES ($1::uuid, $2, $3, $4, 'suggested', 'item_code')`,
      [id(), TENANT_A, p, item],
    );
    await expectTrusted(p);
    await sql(`UPDATE erpnext_item_map SET retired_at = now() WHERE tenant_product_id = $1`, [p]);
    await mapItem(p, item);
    await expectReason(p, "erp_movement_not_in_stock");
    await expectTrusted(other);
    await sql(`UPDATE erpnext_item_map SET retired_at = now() WHERE erpnext_item_ref = $1`, [item]);
    await expectTrusted(p);
  });

  it("refused ERPNext rows of one voucher that add up to nothing leave the figure right", async () => {
    const p = await counted();
    await erpRow(p, "1 day", { quantity: "0" });
    await erpRow(p, "20 hours", { voucher: "PR-X" });
    await expectReason(p, "erp_movement_not_in_stock");
    await erpRow(p, "19 hours", { voucher: "PR-X", quantity: "-5" });
    await expectTrusted(p);
    // Two vouchers that happen to cancel out are still two movements the figure lacks.
    const two = await counted();
    await erpRow(two, "1 day", { voucher: "PR-A" });
    await erpRow(two, "1 day", { voucher: "PR-B", quantity: "-5" });
    await expectReason(two, "erp_movement_not_in_stock");
    // The receipt was on the shelf when it was counted; only its cancellation came after.
    const q = await counted();
    await erpRow(q, "3 days", { voucher: "PR-Y" });
    await erpRow(q, "1 day", { voucher: "PR-Y", quantity: "-5" });
    await expectReason(q, "erp_movement_not_in_stock");
  });

  it("an ERPNext row inside the store's opening stock, created since the count; one created before it", async () => {
    const p = await counted();
    await mapItem(p, `ITEM ${p}`);
    const row = { item: `ITEM ${p}`, outcome: "covered", voucher: `PR ${p}` } as const;
    await erpRow(null, "3 days", { ...row, voucher: `OLD ${p}` });
    await expectTrusted(p);
    await erpRow(null, "1 day", row);
    await expectReason(p, "erp_movement_not_in_stock");
    // Cancelled after the opening stock was read: the import refuses the cancellation, because its original has no movement.
    await erpRow(p, "20 hours", { voucher: row.voucher, quantity: "-5", kind: "duplicate_effect_key" });
    await expectTrusted(p);
  });

  it("Retail Tower's own posting coming back from ERPNext says nothing new", async () => {
    const p = await counted();
    await mapItem(p, `ITEM ${p}`);
    await erpRow(null, "1 day", { item: `ITEM ${p}`, outcome: "retail_provenance" });
    await expectTrusted(p);
  });

  it.each([
    ["goods received", "5"],
    ["goods returned to the supplier", "-5"],
  ])("%s on or before the day of the count, entered after it", async (_what, quantity) => {
    const before = await counted();
    await purchase(before, quantity, "3 days");
    await expectReason(before, "count_unclear");
    const sameDay = await counted();
    await purchase(sameDay, quantity, COUNT);
    await expectReason(sameDay, "count_unclear");
    const after = await counted();
    await purchase(after, quantity, "1 day");
    await expectTrusted(after);
  });

  it("the day of the count is the store's, not UTC's", async () => {
    // Counted half an hour after the store's midnight: in UTC that is still the day before.
    const r = await sql(
      `SELECT (now() - (date_trunc('day', now() AT TIME ZONE $1) - interval '47 hours 30 minutes') AT TIME ZONE $1)::text AS ago`,
      [STORE_ZONE],
    );
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    await legacyCount(p, "10", { recorded: (r.rows[0] as { ago: string }).ago });
    await purchase(p, "5", "2 days", "2 hours");
    await expectReason(p, "count_unclear");
  });

  it("goods received before the count and entered before it", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    await purchase(p, "5", "5 days", "3 days");
    await legacyCount(p, "15");
    await expectTrusted(p);
  });

  it("goods received on the day a session counted them, entered after its cut", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    await sessionCount(p);
    await purchase(p, "5", "0 days");
    await expectTrusted(p);
    await purchase(p, "5", COUNT);
    await expectReason(p, "count_unclear");
  });

  it("what a session's submit judged is settled only when it was entered before the goods were counted", async () => {
    // The cut is 2880 minutes ago, the goods were counted 2840 minutes ago, the submit is 2820 minutes ago.
    for (const [entered, trusted] of [["2850 minutes", true], ["2830 minutes", false]] as const) {
      const p = await product();
      await move(p, "10", { ago: "40 days" });
      const s = await sessionCount(p);
      await purchase(p, "5", COUNT, entered);
      await sql(`UPDATE count_sessions SET submit_snapshot = pg_current_snapshot() WHERE id = $1`, [s]);
      await (trusted ? expectTrusted(p) : expectReason(p, "count_unclear"));
    }
  });

  it("an ERPNext movement posted on or before the day of the count, created there after it", async () => {
    const after = await counted();
    await erpRow(null, "40 days");
    await importedErpRow(after, "5", "1 day");
    await expectTrusted(after);
    const before = await counted();
    await importedErpRow(before, "5", "3 days");
    await expectReason(before, "count_unclear");
    const sameDay = await counted();
    await importedErpRow(sameDay, "5", COUNT);
    await expectReason(sameDay, "count_unclear");
    // Imported before the posting date was kept.
    const unknown = await counted();
    await importedErpRow(unknown, "5", null);
    await expectReason(unknown, "count_unclear");
    const settled = await product();
    await importedErpRow(settled, "10", null, "40 days");
    await legacyCount(settled, "10");
    await expectTrusted(settled);
  });

  it("a movement from before an immediate count, learned after it", async () => {
    const p = await counted();
    await move(p, "-2", { ago: "49 hours", learned: "1 day" });
    await expectReason(p, "count_unclear");
  });

  it("a back-dated immediate count that wiped a later movement", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    await move(p, "-2", { ago: "60 hours" });
    await legacyCount(p, "10", { at: "3 days", recorded: "2 days" });
    await expectReason(p, "count_unclear");
  });

  it("an immediate count while some stock was not sellable; not when it was all sellable again", async () => {
    const p = await product();
    await move(p, "7", { ago: "40 days" });
    await move(p, "3", { ago: "40 days", status: "damaged" });
    await legacyCount(p, "7");
    await expectReason(p, "count_unclear");
    const q = await product();
    await move(q, "10", { ago: "40 days" });
    await move(q, "3", { ago: "30 days", status: "damaged" });
    await move(q, "-3", { ago: "29 days", status: "damaged" });
    await legacyCount(q, "10");
    await expectTrusted(q);
  });

  it("a Count Session: from the cut until the goods were counted is unclear, later is not, and a judged one is not", async () => {
    const counting = await product();
    await move(counting, "10", { ago: "40 days" });
    await sessionCount(counting);
    // The goods were counted 2840 minutes ago and the count was submitted 2820 minutes ago.
    await move(counting, "-2", { ago: "2830 minutes" });
    await expectTrusted(counting);

    const between = await product();
    await move(between, "10", { ago: "40 days" });
    await sessionCount(between);
    await move(between, "-2", { ago: "2850 minutes" });
    await expectReason(between, "count_unclear");

    const after = await product();
    await move(after, "10", { ago: "40 days" });
    await sessionCount(after);
    await move(after, "-2", { ago: "1 day" });
    await expectTrusted(after);

    const judged = await product();
    await move(judged, "10", { ago: "40 days" });
    const s = await sessionCount(judged);
    await move(judged, "-2", { ago: "2850 minutes" });
    await expectReason(judged, "count_unclear");
    await sql(`UPDATE count_sessions SET submit_snapshot = pg_current_snapshot() WHERE id = $1`, [s]);
    await expectTrusted(judged);
  });

  it("an ERPNext movement counts from when ERPNext confirmed it", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    await sessionCount(p);
    const m = await move(p, "5", { ago: "3 days", learned: "1 day", event: "erp_procurement_receipt" });
    await expectReason(p, "count_unclear");
    await sql(
      `INSERT INTO inventory_effect_integration (effect_id, tenant_id, state, erp_confirmed_at)
       VALUES ($1, $2, 'external', now() - interval '1 day')`,
      [m, TENANT_A],
    );
    await expectTrusted(p);
  });

  it("a session cut before snapshots existed uses the time the movement was received", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    const s = await sessionCount(p);
    await sql(`UPDATE count_sessions SET cut_snapshot = NULL WHERE id = $1`, [s]);
    await expectTrusted(p);
    await move(p, "-2", { ago: "3 days", learned: "1 day" });
    await expectReason(p, "count_unclear");
  });

  it("a late movement the session compensated is settled, unless the goods moved after they were counted", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    const s = await sessionCount(p);
    const c = await countOf(s, p);
    const correction = await move(p, "1", { ago: "47 hours", type: "count_correction", event: "count", count: c });
    await expectTrusted(p);
    const late = await move(p, "-2", { ago: "3 days", learned: "1 day" });
    await expectReason(p, "count_unclear");
    const comp = await move(p, "2", { ago: "1 hour", type: "count_correction", event: "count", count: c });
    await expectReason(p, "count_unclear");
    await compensate(s, p, late, correction, comp);
    await expectTrusted(p);
    // Counted before the sale after all: the compensation put sold goods back into the figure.
    await sql(`UPDATE count_observations SET counted_at = now() - interval '4 days' WHERE session_id = $1`, [s]);
    await expectReason(p, "count_unclear");
  });

  it("an older count's correction that lands after a newer count is in the figure twice", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    const old = await sessionCount(p, { cut: "9 days", submitted: "8 days" });
    const c = await countOf(old, p, "8 days");
    await move(p, "3", { ago: "7 days", type: "count_correction", event: "count", count: c });
    await sessionCount(p);
    await expectTrusted(p);
    await move(p, "-1", { ago: "1 day", type: "count_correction", event: "count", count: c });
    await expectReason(p, "count_unclear");
  });

  it("goods counted before the cut: a movement in between is unclear, one that never reached stock is missing", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    await move(p, "-2", { ago: "49 hours" });
    await sessionCount(p, { observed: ["50 hours"] });
    await expectReason(p, "count_unclear");
    const q = await product();
    await move(q, "10", { ago: "40 days" });
    await sale(q, "2", { ago: "49 hours" });
    await sessionCount(q, { observed: ["50 hours"] });
    await expectReason(q, "sales_not_in_stock");
  });

  it("a sale paid before the goods were counted, and finished by its till after a power cut (RTV-37)", async () => {
    const paid = { ago: "46 hours", learned: "46 hours", paid: "49 hours" };
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    const s = await sessionCount(p);
    await drain(await sale(p, "2", { ago: "46 hours", learned: "46 hours", paid: "46 hours" }));
    await expectTrusted(p);
    await drain(await sale(p, "2", paid));
    await expectReason(p, "count_unclear");
    // Judged by the submit: it is in the counted figure.
    await sql(`UPDATE count_sessions SET submit_snapshot = pg_current_snapshot() WHERE id = $1`, [s]);
    await expectTrusted(p);

    // Paid and gone before the count, voided after it: the void puts back goods the count did not see.
    const q = await product();
    await move(q, "10", { ago: "40 days" });
    await sessionCount(q);
    const voided = await sale(q, "2", paid);
    await drain(voided);
    await voidSale(voided);
    await expectReason(q, "count_unclear");
    // Neither movement was written: the goods are back on the shelf, and the figure lacks them.
    const r = await product();
    await move(r, "10", { ago: "40 days" });
    await sessionCount(r);
    await voidSale(await sale(r, "2", paid), { write: false });
    await expectReason(r, "sales_not_in_stock");
  });

  describe("a till whose clock is wrong (RTV-37)", () => {
    /** The till's clock is `ahead` of the server's (negative: behind), as it reports now or reported `reported` ago. */
    const tillClock = async (ahead: string, reported = "0 seconds") => {
      await tillReport({}, reported);
      await sql(`UPDATE device_health SET source_clock_at = last_seen_at + $2::interval WHERE device_id = $1`, [TILL, ahead]);
    };
    /** The goods were counted 2840 minutes ago; the sale after it is unknown to the submit. */
    const countThenSale = async (o: SaleOptions) => {
      const p = await product();
      await move(p, "10", { ago: "40 days" });
      const s = await sessionCount(p);
      const made = await sale(p, "2", { ...o, till: TILL });
      await drain(made);
      return { p, s, made };
    };

    it("fast: a sale paid before the count, stamped and uploaded after it", async () => {
      const { p } = await countThenSale({ ago: "2835 minutes", learned: "2700 minutes" });
      await expectTrusted(p); // no clock known
      await tillClock("10 minutes", "2700 minutes");
      await expectReason(p, "count_unclear");
      await tillClock("10 minutes"); // the till is still fast two days later
      await expectReason(p, "count_unclear");
      await tillClock("0 seconds");
      await expectTrusted(p);
    });

    it("slow: a sale made after the count and uploaded at once, stamped before it", async () => {
      const { p } = await countThenSale({ ago: "2860 minutes", learned: "2810 minutes" });
      await expectReason(p, "count_unclear"); // no clock known
      await tillClock("-50 minutes", "2810 minutes");
      await expectTrusted(p);
      await tillClock("-50 minutes");
      await expectTrusted(p);
      // Uploaded hours later, nobody can tell when it was made.
      await sql(`UPDATE sales SET received_at = now() - interval '1 day' WHERE id IN (SELECT sale_id FROM sale_lines WHERE tenant_product_ref = $1)`, [p]);
      await expectReason(p, "count_unclear");
    });

    it("what the session found late stays unclear after the till's clock is put right", async () => {
      const { p, s, made } = await countThenSale({ ago: "2835 minutes", learned: "2700 minutes" });
      await tillClock("0 seconds");
      await expectTrusted(p);
      await sql(
        `INSERT INTO count_late_event_findings (id, tenant_id, store_id, session_id, tenant_product_ref, assessment, quantity, event_type,
                                                event_reference, source_system, external_id, effect_id, oversell_risk, erp_stamp, detected_in_state)
         SELECT $1::uuid, tenant_id, store_id, $2, tenant_product_ref, 'overstated', 2, 'sale', 'r', 'pos', 'x', id, true, now(), 'confirmed'
           FROM stock_movements WHERE event_type = 'sale' AND event_ref_id = $3`,
        [id(), s, made.saleId],
      );
      await expectReason(p, "count_unclear");
    });
  });

  it("positions counted at different times: anything between the first and the last is unclear", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    await sessionCount(p, { observed: ["2830 minutes", "2850 minutes"] });
    await expectTrusted(p);
    await move(p, "-2", { ago: "2840 minutes" });
    await expectReason(p, "count_unclear");
  });

  it("a recount replaces what was counted before it", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    await move(p, "-2", { ago: "49 hours" });
    const s = await sessionCount(p, { observed: ["2840 minutes", "50 hours"] });
    await expectReason(p, "count_unclear");
    await sql(
      `UPDATE count_session_lines SET reset_after_seq = (SELECT max(seq) FROM count_observations WHERE session_id = $1) WHERE session_id = $1`,
      [s],
    );
    await observation(s, p, "2840 minutes");
    await expectTrusted(p);
    // A second look at the same position replaces the first one too.
    const q = await product();
    await move(q, "10", { ago: "40 days" });
    await move(q, "-2", { ago: "49 hours" });
    await observation(await sessionCount(q, { observed: ["50 hours"] }), q, "2840 minutes");
    await expectTrusted(q);
  });

  it("a figure below zero, and exactly zero", async () => {
    const p = await counted();
    await drain(await sale(p, "10"));
    await expectTrusted(p);
    await drain(await sale(p, "0.5"));
    await expectReason(p, "stock_below_zero");
  });
});

describe("RTV-54 trust — written by the real count services", () => {
  const counter: CountCaller = { tenantId: TENANT_A, userId: ACTOR };
  const counts = () =>
    new CountSessionsService(
      env!.app,
      { findRoleCodeForUserInTenant: () => Promise.resolve("owner") } as unknown as MembershipRepository,
      inventoryOpenQuarantine,
      inventoryCountSales,
      inventoryStoreDirectory,
    );
  const immediate = (p: string, countedQuantity: string) =>
    new StockCountService(env!.app, null).recordStockCount({
      tenantId: TENANT_A,
      storeId: STORE_A_X,
      userId: ACTOR,
      tenantProductRef: p,
      countedQuantity,
      stockingUnit: "ea",
    });
  const observe = async (session: string, p: string, countedQuantity: string) => {
    const primary = await sql(`SELECT id FROM stock_locations WHERE store_id = $1 AND kind = 'primary'`, [STORE_A_X]);
    const locationId = (primary.rows[0] as { id: string }).id;
    await counts().recordObservations(counter, STORE_A_X, session, [
      { productId: p, locationId, inventoryStatus: "sellable", countedQuantity, stockingUnit: "ea" },
    ]);
  };
  const finish = async (session: string) => {
    await counts().submit(counter, STORE_A_X, session);
    const lines = (await counts().listVarianceLines(counter, STORE_A_X, session, null, null, 50)).items;
    const acknowledged = lines
      .filter((l) => l.acknowledgementRequired)
      .map((l) => ({ productId: l.productId, lineVersion: l.lineVersion, note: null }));
    await counts().approve({ ...counter, userId: APPROVER }, STORE_A_X, session, acknowledged);
  };

  beforeEach(async () => {
    await switchWriteOffCheckOff(env!.admin, TENANT_A);
    // RTV-44: a cut needs the ERPNext site on the time zone of this fixture's store.
    await reportSiteZone(env!.admin, TENANT_A, ACTOR, STORE_ZONE);
    await sql(`UPDATE tenant_inventory_settings SET count_sessions_enabled = true WHERE tenant_id = $1`, [TENANT_A]);
    // A count that lowers stock is refused until the tenant has a write-off limit (RTV-28).
    await switchWriteOffCheckOff({ query: sql }, TENANT_A);
    // The submit needs every till of the store drained with its clock known, and an import, after the last count.
    await sql(`UPDATE devices SET expires_at = now() WHERE store_id = $1 AND id <> $2`, [STORE_A_X, TILL]);
    await tillReport({ device_seq_floor: 5, device_seq_last_issued: 5 }, "-1 hour");
    await sql(`UPDATE device_health SET source_clock_at = last_seen_at WHERE device_id = $1`, [TILL]);
    await erpRow(null, "40 days");
    await sql(`UPDATE erp_stock_import_runs SET started_at = now() + interval '1 hour', ended_at = now() + interval '1 hour' WHERE store_id = $1`, [STORE_A_X]);
  });
  afterEach(async () => {
    await sql(`UPDATE tenant_inventory_settings SET count_sessions_enabled = false WHERE tenant_id = $1`, [TENANT_A]);
  });

  /** A cut ten minutes ago, then what happened `between`, then a count of the shelf now. */
  const cutSellCount = async (p: string, counted: string, between: () => Promise<unknown>) => {
    await mapItem(p, `ITEM ${p}`);
    const s = (await counts().createSession(counter, STORE_A_X, [p], null)).id;
    await counts().takeCut(counter, STORE_A_X, s);
    await sql(`UPDATE count_sessions SET cut_at = now() - interval '10 minutes' WHERE id = $1`, [s]);
    await between();
    await observe(s, p, counted);
    await finish(s);
    return s;
  };

  it("a session that counts after its cut, with nothing sold and with a sale in between (RTV-37)", async () => {
    const still = await product();
    await move(still, "10", { ago: "40 days" });
    await cutSellCount(still, "8", () => Promise.resolve());
    expect((await expectTrusted(still)).sellableOnHand).toBe("8.0000");

    const sold = await product();
    await move(sold, "10", { ago: "40 days" });
    // It reached the server well before the count, so the count judges it.
    const s = await cutSellCount(sold, "7", async () => drain(await sale(sold, "3", { ago: "5 minutes" })));
    expect((await sql(`SELECT refusal_code FROM count_session_lines WHERE session_id = $1`, [s])).rows).toEqual([{ refusal_code: null }]);
    expect((await expectTrusted(sold)).sellableOnHand).toBe("7.0000");
  });

  it("a product the submit could not judge was not counted", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    await cutSellCount(p, "7", async () => drain(await sale(p, "3", { ago: "0 seconds" })));
    await expectReason(p, "last_count_not_applied");
  });

  it("an immediate count that could not see a sale still being written", async () => {
    await sql(`UPDATE tenant_inventory_settings SET count_sessions_enabled = false WHERE tenant_id = $1`, [TENANT_A]);
    const racing = await product();
    await move(racing, "10", { ago: "40 days" });
    const s = await sale(racing, "3", { ago: "1 minute" });
    await inTenant(async (c) => {
      await writeSaleLineEffects(c, { tenantId: TENANT_A, storeId: STORE_A_X, saleId: s.saleId });
      await immediate(racing, "7");
    });
    expect((await expectReason(racing, "count_unclear")).sellableOnHand).toBe("4.0000");
    const settled = await product();
    await move(settled, "10", { ago: "40 days" });
    await drain(await sale(settled, "3", { ago: "1 minute" }));
    await immediate(settled, "6");
    expect((await expectTrusted(settled)).sellableOnHand).toBe("6.0000");
  });

  it("the figure and its trust are read from one moment", async () => {
    await sql(`UPDATE tenant_inventory_settings SET count_sessions_enabled = false WHERE tenant_id = $1`, [TENANT_A]);
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    const real = ConsoleReorderSuggestionsService.prototype.pairFigures;
    const spy = jest.spyOn(ConsoleReorderSuggestionsService.prototype, "pairFigures").mockImplementationOnce(async function (
      this: ConsoleReorderSuggestionsService,
      ...args
    ) {
      const figures = await real.apply(this, args);
      await immediate(p, "4");
      return figures;
    });
    const during = await explainOnly(p, STORE_A_X);
    expect([during.trust.reason, during.sellableOnHand]).toEqual(["never_counted", "10.0000"]);
    spy.mockRestore();
    expect((await expectTrusted(p)).sellableOnHand).toBe("4.0000");
  });

  it("so are the figures of a list and their trust (RTV-61)", async () => {
    await sql(`UPDATE tenant_inventory_settings SET count_sessions_enabled = false WHERE tenant_id = $1`, [TENANT_A]);
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    const real = StockTrustService.prototype.withTrust;
    const spy = jest.spyOn(StockTrustService.prototype, "withTrust").mockImplementation(async function (this: StockTrustService, ...args) {
      // The list may have more than one page; count while the product's own page is read.
      if (JSON.stringify(args[2]).includes(p)) await immediate(p, "4");
      return await real.apply(this, args);
    });
    const during = (await listed(STORE_A_X)).find((r) => r["productId"] === p);
    expect(during).toEqual(expect.objectContaining({ sellableOnHand: "10.0000", trust: expect.objectContaining({ reason: "never_counted" }) }));
    spy.mockRestore();
    await expectTrusted(p);
  });
});

describe("RTV-54 figures", () => {
  it("a trusted pair has the list's figures, field by field", async () => {
    const p = await counted();
    await drain(await sale(p, "4"));
    await sale(p, "24", { ago: "10 days" });
    const list = await get(SES_OWNER_ALL, `${LIST}?limit=100&store_id=${STORE_A_X}`);
    const row = (list.body as { rows: Array<Record<string, unknown>> }).rows.find((r) => r["productId"] === p)!;
    const body = (await expectTrusted(p)) as unknown as Record<string, unknown>;
    const shared = Object.keys(row).filter((k) => !["suggestedQuantity", "shortHistory", "onOrder", "reorderLevel"].includes(k));
    expect(shared).toHaveLength(18);
    for (const key of shared) expect([key, body[key]]).toEqual([key, row[key]]);
    expect(body["daysOfCover"]).toBe("6.0");
  });

  it("says how many lines were sold in another unit, which no figure holds", async () => {
    const p = await counted();
    await sale(p, "50", { ago: "5 days", unit: "box" });
    await sale(p, "1", { ago: "5 days" });
    expect(await expectTrusted(p)).toEqual(expect.objectContaining({ unitMismatchLines: 1, unitsSold: "1.0000" }));
  });

  it("counts a line sold under another name for one piece like the list, and trusts the figure it lowered (RTV-107)", async () => {
    const p = await counted();
    // Today's sale, which the figure leaves out. `day` keeps it today in the hour after the store's midnight.
    const s = await sale(p, "2", { ago: "1 hour", unit: "unit", day: 0 });
    expect((await drain(s)).skipped).toEqual([]);
    await sale(p, "3", { ago: "5 days", unit: "unit" });
    const body = await expectTrusted(p);
    expect(body).toEqual(expect.objectContaining({ unitMismatchLines: 0, unitsSold: "3.0000" }));
    expect(body.paceChange?.last7Days.unitsSold).toBe("3.0000");
  });

  it("splits the pace into 7 and 21 days, and not without 28 covered days", async () => {
    const p = await counted();
    await sale(p, "7", { day: 7 });
    await sale(p, "21", { day: 8 });
    expect((await explain(p)).paceChange).toEqual({
      last7Days: { unitsSold: "7.0000", velocityPerDay: "1.0000" },
      previous21Days: { unitsSold: "21.0000", velocityPerDay: "1.0000" },
    });
    await switchSales("20 days");
    expect((await explain(p)).paceChange).toBeNull();
  });

  it("sums sellable movements of the window by kind, and finds the last delivery at any age", async () => {
    const p = await product();
    await move(p, "5", { ago: "50 days", event: "purchase_receipt" });
    await move(p, "3", { ago: "9 days", event: "transfer", type: "transfer_in" });
    await move(p, "-2", { ago: "8 days", event: "transfer", type: "transfer_out" });
    await move(p, "4", { ago: "7 days", event: "adjustment", type: "adjustment" });
    await move(p, "9", { ago: "6 days", event: "adjustment", type: "adjustment", status: "damaged" });
    await move(p, "-1", { ago: "5 days", event: "purchase_return" });
    await move(p, "6", { ago: "4 days", event: "erp_procurement_receipt" });
    await move(p, "1", { ago: "3 days", event: "erp_correction" });
    const body = await explain(p);
    expect(body.movements).toEqual([
      { kind: "delivered", quantity: "6.0000", count: 1 },
      { kind: "returned_to_supplier", quantity: "-1.0000", count: 1 },
      { kind: "transferred_in", quantity: "3.0000", count: 1 },
      { kind: "transferred_out", quantity: "-2.0000", count: 1 },
      { kind: "other", quantity: "5.0000", count: 2 },
    ]);
    expect(body.lastDelivery).toEqual(expect.objectContaining({ quantity: "6.0000", source: "supplier" }));
    const old = await product();
    await move(old, "5", { ago: "90 days", event: "transfer", type: "transfer_in" });
    expect((await explain(old)).lastDelivery).toEqual(expect.objectContaining({ quantity: "5.0000", source: "transfer" }));
    expect((await explain(old)).movements).toEqual([]);
  });

  it("skips a delivery ERPNext cancelled", async () => {
    const p = await product();
    await move(p, "5", { ago: "9 days", event: "erp_procurement_receipt" });
    const cancelled = await move(p, "7", { ago: "4 days", event: "erp_procurement_receipt" });
    const reversal = await move(p, "-7", { ago: "3 days", event: "erp_procurement_receipt" });
    await sql(`UPDATE stock_movements SET compensates_effect_id = $2 WHERE id = $1`, [reversal, cancelled]);
    const body = await explain(p);
    expect(body.lastDelivery).toEqual(expect.objectContaining({ quantity: "5.0000" }));
    expect(body.movements).toEqual([{ kind: "delivered", quantity: "5.0000", count: 3 }]);
  });

  it("ends the window at the store's own midnight, not UTC's", async () => {
    const p = await product();
    const today = await move(p, "5", { event: "purchase_receipt" });
    const yesterday = await move(p, "3", { event: "purchase_receipt" });
    const midnight = `(date_trunc('day', now() AT TIME ZONE '${STORE_ZONE}') AT TIME ZONE '${STORE_ZONE}')`;
    await sql(`UPDATE stock_movements SET occurred_at = ${midnight} WHERE id = $1`, [today]);
    await sql(`UPDATE stock_movements SET occurred_at = ${midnight} - interval '1 second' WHERE id = $1`, [yesterday]);
    expect((await explain(p)).movements).toEqual([{ kind: "delivered", quantity: "3.0000", count: 1 }]);
  });

  it("answers a carried product with no sale and no stock", async () => {
    const body = await explain(await product());
    expect(body).toEqual(
      expect.objectContaining({ sellableOnHand: null, unitsSold: "0.0000", movements: [], causes: [], lastDelivery: null }),
    );
  });
});

describe("RTV-54 causes", () => {
  const codes = (b: Explanation) => b.causes.map((c) => `${c.code}:${c.quantity}`);

  /** A product with stock older than the window, so its unit is known. */
  const stocked = async (): Promise<string> => {
    const p = await product();
    await move(p, "100", { ago: "60 days" });
    return p;
  };

  it("selling_faster needs 1.5 times the earlier rate and 3 extra units", async () => {
    const at = await stocked();
    await sale(at, "18", { day: 10 });
    await sale(at, "9", { day: 2 });
    expect(codes(await explain(at))).toContain("selling_faster:3.0000");
    const slower = await stocked();
    await sale(slower, "18", { day: 10 });
    await sale(slower, "8.99", { day: 2 });
    expect(codes(await explain(slower)).join()).not.toContain("selling_faster");
    const busy = await stocked();
    await sale(busy, "60", { day: 10 });
    await sale(busy, "29.99", { day: 2 });
    expect(codes(await explain(busy))).toEqual(["no_delivery:null"]);
    await sale(busy, "0.01", { day: 2 });
    expect(codes(await explain(busy))).toEqual(["selling_faster:10.0000", "no_delivery:null"]);
    const few = await stocked();
    await sale(few, "2.99", { day: 2 });
    expect(codes(await explain(few))).toEqual(["no_delivery:null"]);
    await sale(few, "0.01", { day: 2 });
    expect(codes(await explain(few))).toEqual(["selling_faster:3.0000", "no_delivery:null"]);
  });

  it("sold_more_than_received, no_delivery, and neither at the limit", async () => {
    const more = await product();
    await sale(more, "8", { day: 10 });
    await move(more, "7", { ago: "12 days", event: "purchase_receipt" });
    expect(codes(await explain(more))).toEqual(["sold_more_than_received:1.0000"]);
    await move(more, "1", { ago: "12 days", event: "transfer", type: "transfer_in" });
    expect(codes(await explain(more))).toEqual([]);
    const none = await product();
    await move(none, "7", { ago: "60 days", event: "purchase_receipt" });
    await sale(none, "1", { day: 10 });
    expect(codes(await explain(none))).toEqual(["no_delivery:null"]);
  });

  it("stock added by another entry came in too, unless ERPNext cancelled it", async () => {
    const p = await product();
    await sale(p, "8", { day: 10 });
    await move(p, "7", { ago: "12 days", event: "adjustment", type: "inbound" });
    await move(p, "-1", { ago: "11 days", event: "adjustment", type: "outbound" });
    expect(codes(await explain(p))).toEqual(["sold_more_than_received:1.0000"]);
    const made = await move(p, "1", { ago: "12 days", event: "erp_manufacturing" });
    expect(codes(await explain(p))).toEqual([]);
    const undone = await move(p, "-1", { ago: "9 days", event: "erp_manufacturing" });
    await sql(`UPDATE stock_movements SET compensates_effect_id = $2 WHERE id = $1`, [undone, made]);
    expect(codes(await explain(p))).toEqual(["sold_more_than_received:1.0000"]);
  });

  it("orders by quantity, and leaves a correction out while sales do not lower stock", async () => {
    const p = await product();
    await move(p, "50", { ago: "60 days", event: "purchase_receipt" });
    await sale(p, "1", { day: 10 });
    await move(p, "-2", { ago: "9 days", event: "transfer", type: "transfer_out" });
    await move(p, "-6", { ago: "8 days", event: "purchase_return" });
    const c = id();
    await sql(
      `INSERT INTO stock_counts (id, tenant_id, store_id, tenant_product_ref, counted_quantity, derived_on_hand_at_count, stocking_unit,
                                 counted_at, created_at, created_by)
       VALUES ($1::uuid, $2, $3, $4, 38, 42, 'ea', now() - interval '7 days', now() - interval '7 days', $5)`,
      [c, TENANT_A, STORE_A_X, p, ACTOR],
    );
    await sql(
      `INSERT INTO stock_movements (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, stock_count_id,
                                    occurred_at, received_at, created_by, event_type, event_ref_id, stock_location_id, inventory_status)
       VALUES ($1::uuid, $2, $3, 'count_correction', -4, 'ea', $4, $5, now() - interval '7 days', now() - interval '7 days', $6, 'count', $5,
               (SELECT id FROM stock_locations WHERE store_id = $3 AND kind = 'primary'), 'sellable')`,
      [id(), TENANT_A, STORE_A_X, p, c, ACTOR],
    );
    expect(codes(await explain(p))).toEqual([
      "returned_to_supplier:6.0000",
      "corrected_down:4.0000",
      "transferred_out:2.0000",
      "no_delivery:null",
    ]);
    await switchSales(null);
    expect(codes(await explain(p))).toEqual(["returned_to_supplier:6.0000", "transferred_out:2.0000", "no_delivery:null"]);
  });
});

describe("RTV-54 access", () => {
  it("the roles, stores and the non-disclosing 404 are the list's", async () => {
    const p = await counted();
    expect((await get(SES_MANAGER, path(p))).status).toBe(200);
    expect((await get(SES_ADMIN_SPEC, path(p))).status).toBe(200);
    refused(await get(SES_ADMIN_SPEC, path(p, STORE_A_Y)), 404, "not_found");
    refused(await get(SES_MANAGER_ACTIVE, path(p)), 404, "not_found");
    refused(await get(SES_STAFF, path(p)), 404, "not_found");
    refused(await get(SES_STAFF, `${LIST}/x/explanation`), 404, "not_found");
    for (const store of [STORE_B_X, S_DELETED, NON_EXISTENT]) refused(await get(SES_OWNER_ALL, path(p, store)), 404, "not_found");
    const bearer = await request(app!.getHttpServer()).get(path(p)).set("Authorization", `Bearer ${DASHBOARD_TOKEN}`);
    expect(bearer.status).toBe(401);
    expect((await get(null, path(p))).status).toBe(401);
  });

  it("a product that is another tenant's, inactive, unknown or not carried is the same 404", async () => {
    const foreign = id();
    await sql(
      `INSERT INTO tenant_products (id, tenant_id, name, tax_category, is_active, created_by, updated_by)
       VALUES ($1::uuid, $2, 'B', 'standard', true, $3, $3)`,
      [foreign, TENANT_B, ACTOR],
    );
    const inactive = await counted();
    await sql(`UPDATE tenant_products SET is_active = false WHERE id = $1`, [inactive]);
    const notCarried = await counted();
    await sql(
      `INSERT INTO store_product_overrides (id, tenant_id, store_id, product_id, is_active, created_by, updated_by)
       VALUES ($1::uuid, $2, $3, $4, false, $5, $5)`,
      [id(), TENANT_A, STORE_A_X, notCarried, ACTOR],
    );
    const bodies = [];
    for (const p of [foreign, inactive, notCarried, NON_EXISTENT]) {
      const res = await get(SES_OWNER_ALL, path(p));
      refused(res, 404, "not_found");
      const { code, message } = (res.body as { error: { code: string; message: string } }).error;
      bodies.push(`${code} ${message}`);
    }
    expect(new Set(bodies).size).toBe(1);
  });

  it("refuses a malformed request with 400", async () => {
    const p = uuid("5400ffff");
    for (const url of [
      `${LIST}/not-a-uuid/explanation?store_id=${STORE_A_X}`,
      `${LIST}/${p}/explanation`,
      `${LIST}/${p}/explanation?store_id=x`,
      `${LIST}/${p}/explanation?store_id=${STORE_A_X}&store_id=${STORE_A_X}`,
      `${LIST}/${p}/explanation?store_id=${STORE_A_X}&target_cover_days=7`,
    ]) {
      refused(await get(SES_OWNER_ALL, url), 400, "validation_error");
    }
  });

  it("writes nothing", async () => {
    const p = await counted();
    const count = async () =>
      (await sql(`SELECT (SELECT count(*) FROM stock_movements) + (SELECT count(*) FROM audit_events) + (SELECT count(*) FROM outbox_events) AS n`)).rows[0];
    const before = await count();
    await explain(p);
    expect(await count()).toEqual(before);
  });
});

describe("RTV-61 the list and the explanation", () => {
  /** The trust of the product at both stores, from one list of the whole scope. */
  async function atBothStores(p: string): Promise<string[]> {
    const res = await get(SES_OWNER_ALL, `${LIST}?limit=100`);
    const { rows, nextCursor } = res.body as { rows: Array<Explanation>; nextCursor: string | null };
    const found = [STORE_A_X, STORE_A_Y].map((store) => rows.find((r) => r.productId === p && r.storeId === store));
    if (found.some((r) => r === undefined)) throw new Error(`not on the first page (more: ${String(nextCursor !== null)})`);
    return found.map((r) => r!.trust.reason ?? "trusted");
  }

  it("one store's till, held sale or ERPNext row does not touch the same product at another store of the same page", async () => {
    const p = await product();
    for (const store of [STORE_A_X, STORE_A_Y]) {
      await move(p, "10", { ago: "40 days", store });
      await legacyCount(p, "10", { store });
      // Sold fast before the count, so both rows are near the top of the list.
      await sale(p, "5000", { ago: "3 days", store });
    }
    expect(await atBothStores(p)).toEqual(["trusted", "trusted"]);
    await tillReport({ sale_queue_pending: 1 });
    expect(await atBothStores(p)).toEqual(["sales_waiting_on_till", "trusted"]);
    await tillReport();
    await heldSale({ body: { lines: [{ tenantProductRef: p }] }, occurred: "1 day" });
    expect(await atBothStores(p)).toEqual(["sale_held_back", "trusted"]);
    await sql(`DELETE FROM sale_quarantine_items WHERE store_id = $1`, [STORE_A_X]);
    await erpRow(p, "1 day");
    expect(await atBothStores(p)).toEqual(["erp_movement_not_in_stock", "trusted"]);
  });

  it("were compared for every reason of the contract", () => {
    const doc = contractDocument(allContracts(), CONTRACT_ID) as unknown as {
      components: { schemas: { StockTrust: { properties: { reason: { enum: (string | null)[] } } } } };
    };
    const reasons = doc.components.schemas.StockTrust.properties.reason.enum.filter((r) => r !== null);
    expect([...reasonsSeenInList].sort()).toEqual([...reasons].sort());
  });
});
