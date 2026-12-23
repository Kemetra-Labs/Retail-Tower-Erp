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

import { InventoryErpStockGapsModule } from "../../../src/erp-sync/inventory-erp-stock-gaps.module";
import { ConsoleReorderSuggestionsModule } from "../../../src/inventory/reorder-suggestions/reorder-suggestions.module";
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
import { DASHBOARD_TOKEN, SES_MANAGER, SES_MANAGER_ACTIVE, SES_STAFF } from "../../console-sales/__support__/console-sales-fixture";

const CONTRACT_ID = "reorder-suggestions";
const LIST = "/api/v1/inventory/reorder-suggestions";
const uuid = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const ACTOR = uuid("5400e001");
const TILL = uuid("5400de01");
const CAIRO = "Africa/Cairo";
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
}
async function move(p: string, quantity: string, o: MoveOptions = {}): Promise<string> {
  const m = id();
  await sql(
    `INSERT INTO stock_movements (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, occurred_at,
                                  received_at, created_by, origin, event_type, event_ref_id, stock_location_id, inventory_status)
     SELECT $1::uuid, $2::uuid, $3::uuid, $4, $5::numeric, 'ea', $6, now() - $7::interval, now() - $8::interval, $9,
            CASE WHEN $10 LIKE 'erp\\_%' THEN 'erp_external' ELSE 'retail' END, $10, CASE WHEN $10::text IS NOT NULL THEN $1::uuid END,
            (SELECT id FROM stock_locations WHERE store_id = $3::uuid AND kind = 'primary'), $11`,
    [m, TENANT_A, o.store ?? STORE_A_X, o.type ?? (quantity.startsWith("-") ? "outbound" : "inbound"), quantity, p, o.ago ?? "1 day",
      o.learned ?? o.ago ?? "1 day", ACTOR, o.event ?? null, o.status ?? "sellable"],
  );
  return m;
}

/** An immediate stock count: `recorded` is when the server got it, `counted` the time the clerk gave. */
async function legacyCount(p: string, counted: string, o: { recorded?: string; at?: string } = {}): Promise<string> {
  const c = id();
  await sql(
    `INSERT INTO stock_counts (id, tenant_id, store_id, tenant_product_ref, counted_quantity, derived_on_hand_at_count, stocking_unit,
                               counted_at, created_at, created_by)
     VALUES ($1::uuid, $2, $3, $4, $5::numeric, $5::numeric, 'ea', now() - $6::interval, now() - $7::interval, $8)`,
    [c, TENANT_A, STORE_A_X, p, counted, o.at ?? o.recorded ?? COUNT, o.recorded ?? COUNT, ACTOR],
  );
  return c;
}

/** A Count Session of one product whose cut sees exactly the movements committed so far. No correction (zero variance). */
async function sessionCount(
  p: string,
  o: { cut?: string; submitted?: string; state?: string; refusal?: string } = {},
): Promise<string> {
  const s = id();
  const state = o.state ?? "confirmed";
  await sql(
    `INSERT INTO count_sessions (id, tenant_id, store_id, state, scope_product_ids, opened_by, cut_at, cut_watermark, cut_taken_by,
                                 cut_snapshot, submitted_by, submitted_at, submit_snapshot, approved_by, approved_at,
                                 approval_policy, self_approved)
     VALUES ($1::uuid, $2, $3, $4, ARRAY[$5::uuid], $6, now() - $7::interval, 'w', $6, pg_current_snapshot(), $6, now() - $8::interval,
             NULL,
             CASE WHEN $4 <> 'submitted' THEN $6::uuid END, CASE WHEN $4 <> 'submitted' THEN now() - $8::interval END,
             CASE WHEN $4 <> 'submitted' THEN 'strict_separation' END, CASE WHEN $4 <> 'submitted' THEN false END)`,
    [s, TENANT_A, STORE_A_X, state, p, ACTOR, o.cut ?? COUNT, o.submitted ?? "47 hours"],
  );
  await sql(
    `INSERT INTO count_session_lines (session_id, tenant_id, store_id, tenant_product_ref, stocking_unit, expected_total, refusal_code)
     VALUES ($1::uuid, $2, $3, $4, 'ea', 10, $5)`,
    [s, TENANT_A, STORE_A_X, p, o.refusal ?? null],
  );
  return s;
}

interface SaleOptions {
  readonly ago?: string;
  readonly learned?: string;
  readonly unit?: string;
  /** Business day, whole days before the store's today; default the day of `ago`. */
  readonly day?: number;
  readonly store?: string;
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
                        external_id, payload_hash, created_by)
     SELECT $1::uuid, $2::uuid, $3::uuid, 'USD', 1, now() - $4::interval, now() - $5::interval,
            COALESCE((now() AT TIME ZONE '${CAIRO}')::date - $6::int, ((now() - $4::interval) AT TIME ZONE '${CAIRO}')::date),
            'rtv54', $1::uuid::text, 'h', $7`,
    [saleId, TENANT_A, o.store ?? STORE_A_X, o.ago ?? "1 day", o.learned ?? o.ago ?? "1 day", o.day ?? null, ACTOR],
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
     VALUES ($1::uuid, $2, $3, $4, now() - $5::interval, now() - $5::interval, (now() AT TIME ZONE '${CAIRO}')::date, 'rtv54', $1::uuid::text, 'h', $6)`,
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
     VALUES ($1::uuid, $2, $3, $4, 1, now() - $5::interval, now() - $5::interval, (now() AT TIME ZONE '${CAIRO}')::date - 1, 'USD', 1, 'rtv54',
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
async function tillReport(counts: Readonly<Record<string, number>> = {}): Promise<void> {
  const columns = { ...Object.fromEntries(TILL_QUEUES.map((c) => [c, 0])), ...counts };
  const names = Object.keys(columns);
  await sql(
    `INSERT INTO device_health (device_id, tenant_id, last_seen_at, ${names.join(", ")})
     VALUES ($1, $2, now(), ${names.map((_, i) => `$${i + 3}`).join(", ")})
     ON CONFLICT (device_id) DO UPDATE SET ${names.map((n) => `${n} = EXCLUDED.${n}`).join(", ")}`,
    [TILL, TENANT_A, ...Object.values(columns)],
  );
}

/** An ERPNext stock row of the product, created `ago`, that the import refused for its unit. */
async function refusedErpRow(p: string, ago: string): Promise<void> {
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
     VALUES ($1::uuid, $2, $3, $4, $5, $1::uuid::text, 0, 'Purchase Receipt', 'PR-1', 'ITEM', now() - $6::interval, false, 5, 'Box', 'finding', $7)`,
    [row, TENANT_A, STORE_A_X, page, ref, ago, p],
  );
  await sql(
    `INSERT INTO erp_stock_import_findings (id, tenant_id, store_id, page_id, row_id, erpnext_warehouse_ref, kind)
     VALUES ($1::uuid, $2, $3, $4, $5, $6, 'uom_mismatch')`,
    [id(), TENANT_A, STORE_A_X, page, row, ref],
  );
}

const path = (p: string, store = STORE_A_X): string => `${LIST}/${p}/explanation?store_id=${store}`;
function get(session: string | null, url: string): request.Test {
  const req = request(app!.getHttpServer()).get(url);
  return session === null ? req : req.set("x-test-session", session);
}
async function explain(p: string, store = STORE_A_X): Promise<Explanation> {
  const res = await get(SES_OWNER_ALL, path(p, store));
  if (res.status !== 200) throw new Error(`expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  expect(res.headers["cache-control"]).toBe("no-store");
  if (!explanationSchema(res.body)) throw new Error(`contract violation: ${JSON.stringify(explanationSchema.errors)}`);
  return res.body as Explanation;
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
  await sql(`INSERT INTO users (id, email) VALUES ($1, 'rtv54-actor@example.test')`, [ACTOR]);
  await sql(`UPDATE stores SET created_at = now() - interval '200 days', timezone = $2 WHERE tenant_id = $1`, [TENANT_A, CAIRO]);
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

  it("checks every line when there are more than one page of them", async () => {
    const p = await counted();
    await sql(
      `WITH s AS (
         INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, received_at, business_date, source_system,
                            external_id, payload_hash, created_by)
         SELECT gen_random_uuid(), $1, $2, 'USD', 1, now() - interval '1 day', now() - interval '1 day', current_date - 1, 'rtv54-bulk',
                $3::uuid::text || g, 'h', $4 FROM generate_series(1, 2100) g RETURNING id)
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
    await refusedErpRow(p, "3 days");
    await expectTrusted(p);
    await refusedErpRow(p, "1 day");
    await expectReason(p, "delivery_not_in_stock");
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

  it("a Count Session: between cut and submit is unclear, after submit is not, and a judged one is not", async () => {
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

  it("a late movement that was compensated is settled", async () => {
    const p = await product();
    await move(p, "10", { ago: "40 days" });
    const s = await sessionCount(p);
    const count = await move(p, "1", { ago: "40 days" });
    const late = await move(p, "-2", { ago: "3 days", learned: "1 day" });
    const comp = await move(p, "2", { ago: "3 days", learned: "1 hour", type: "adjustment" });
    await expectReason(p, "count_unclear");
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
       VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, 2, '{"doctype":"Stock Reconciliation","name":"x"}', 'r', $9, repeat('a', 64), '{}')`,
      [id(), TENANT_A, STORE_A_X, s, p, late, count, comp, ACTOR],
    );
    // `count` stands in for the correction: a movement the cut did not see, stamped long before it.
    await sql(`UPDATE stock_movements SET occurred_at = now() WHERE id = $1`, [count]);
    await expectTrusted(p);
  });

  it("a figure below zero, and exactly zero", async () => {
    const p = await counted();
    await drain(await sale(p, "10"));
    await expectTrusted(p);
    await drain(await sale(p, "0.5"));
    await expectReason(p, "stock_below_zero");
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
    const shared = Object.keys(row).filter((k) => !["suggestedQuantity", "unitMismatchLines", "shortHistory"].includes(k));
    expect(shared).toHaveLength(16);
    for (const key of shared) expect([key, body[key]]).toEqual([key, row[key]]);
    expect(body["daysOfCover"]).toBe("6.0");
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
    const midnight = `(date_trunc('day', now() AT TIME ZONE '${CAIRO}') AT TIME ZONE '${CAIRO}')`;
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
