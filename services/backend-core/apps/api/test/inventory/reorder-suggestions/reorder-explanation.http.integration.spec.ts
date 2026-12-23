/**
 * RTV-54 — why one product is running out, and whether its recorded stock can be trusted
 * (`inventory/reorder-suggestions.yaml`, `consoleGetReorderExplanation`), over HTTP against real Postgres (every
 * migration, the NOBYPASSRLS `app_test` pool) and the real module graph. Only cookie authentication is faked, as in
 * `reorder-suggestions.http.integration.spec.ts`.
 *
 * Every test seeds its own product at store X (UTC, 100 days old) and sets the tenant's sale-effects switch itself. Times
 * are hours before the run. A `counted` product was counted at -100 h, sold after it, and each neighbour of the trust rule
 * changes one fact.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { randomUUID } from "node:crypto";

import { Module, type INestApplication } from "@nestjs/common";
import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import request from "supertest";

import { ingestRows } from "../../../src/erp-sync/erpnext-stock-import/stock-import.ingest";
import type { ConsoleReorderExplanation } from "../../../src/inventory/reorder-suggestions/reorder-explanation.service";
import { ConsoleReorderSuggestionsModule } from "../../../src/inventory/reorder-suggestions/reorder-suggestions.module";
import { InventoryErpStockChangesModule } from "../../../src/erp-sync/erpnext-stock-import/inventory-erp-stock-changes.module";
import { InventoryPurchaseDatesModule } from "../../../src/purchasing/inventory-purchase-dates.module";
import { InventorySalesHistoryModule } from "../../../src/sales/inventory-sales-history.module";
import { InventoryStoreDirectoryModule } from "../../../src/stores/inventory-store-directory.module";
import { allContracts, contractDocument } from "../../_helpers/openapi-contract";
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../../_helpers/postgres-container";
import { STORE_A_X, STORE_B_X, TENANT_A, TENANT_B } from "../../catalog/__support__/isolation-harness";
import { seedConsoleCatalogFixture } from "../../catalog/console-catalog/__support__/console-catalog-fixture";
import {
  bootScopedApp,
  NON_EXISTENT,
  S_DELETED,
  SES_ADMIN_SPEC,
  SES_OWNER_ALL,
} from "../../catalog/erpnext-reconciliation/__support__/read-store-scope";
import { DASHBOARD_TOKEN, SES_MANAGER, SES_MANAGER_ACTIVE, SES_STAFF } from "../../console-sales/__support__/console-sales-fixture";

const PATH = "/api/v1/inventory/reorder-suggestions/explanation";
const ACTOR = randomUUID();
const DEVICE = randomUUID();
const SUPPLIER = randomUUID();
const RUN = Date.now();
const HOUR = 3_600_000;
/** `h` hours before the run, as a timestamp. */
const ago = (h: number): string => new Date(RUN - h * HOUR).toISOString();
const COUNTED = 100;

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let dockerSkipped = false;
let schema: ValidateFunction;

const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);

@Module({
  imports: [ConsoleReorderSuggestionsModule, InventoryStoreDirectoryModule, InventorySalesHistoryModule, InventoryPurchaseDatesModule, InventoryErpStockChangesModule],
})
class ExplanationHarness {}

const db = (sql: string, params: unknown[]): Promise<unknown> => env!.admin.query(sql, params);

/** The tenant's switch: sales lower stock since `h` hours ago, or never (null, the default of a tenant). */
async function salesLowerStockSince(h: number | null): Promise<void> {
  await db(
    `INSERT INTO tenant_inventory_settings (tenant_id, updated_by, sale_effects_activated_at, sale_effects_activated_by)
     VALUES ($1, $2, $3::timestamptz, CASE WHEN $3::timestamptz IS NULL THEN NULL ELSE $2::uuid END)
     ON CONFLICT (tenant_id) DO UPDATE SET sale_effects_activated_at = EXCLUDED.sale_effects_activated_at,
                                          sale_effects_activated_by = EXCLUDED.sale_effects_activated_by`,
    [TENANT_A, ACTOR, h === null ? null : ago(h)],
  );
}

async function product(opts: { tenantId?: string; active?: boolean; tracking?: string } = {}): Promise<string> {
  const id = randomUUID();
  await db(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, is_active, tracking_mode, created_by, updated_by)
     VALUES ($1, $2, 'RTV-54 ' || $1::uuid::text, 'standard', $3, $4, $5, $5)`,
    [id, opts.tenantId ?? TENANT_A, opts.active ?? true, opts.tracking ?? "none", ACTOR],
  );
  return id;
}

interface MoveSpec {
  readonly at: number;
  readonly received?: number;
  readonly type?: string;
  readonly event?: string;
  readonly ref?: string;
  readonly line?: string;
  readonly countId?: string;
  readonly status?: string;
}

async function move(productId: string, quantity: string, spec: MoveSpec): Promise<string> {
  const id = randomUUID();
  await db(
    `INSERT INTO stock_movements
       (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, reason, occurred_at,
        received_at, created_by, event_type, event_ref_id, sale_line_id, stock_count_id, stock_location_id, inventory_status)
     VALUES ($1, $2, $3, $4, $5::numeric, 'ea', $6, 'rtv54', $7, $8, $9, $10, $11, $12, $13,
             (SELECT id FROM stock_locations WHERE store_id = $3::uuid AND kind = 'primary'), $14)`,
    [
      id,
      TENANT_A,
      STORE_A_X,
      spec.type ?? "adjustment",
      quantity,
      productId,
      ago(spec.at),
      ago(spec.received ?? spec.at),
      ACTOR,
      spec.event ?? null,
      spec.event === undefined ? null : (spec.ref ?? randomUUID()),
      spec.line ?? null,
      spec.countId ?? null,
      spec.status ?? "sellable",
    ],
  );
  return id;
}

interface SoldLine {
  readonly saleId: string;
  readonly lineId: string;
}

/** A sale of `quantity`; with `effect` it lowers stock as the capture does. */
async function sell(
  productId: string,
  quantity: string,
  at: number,
  opts: { effect: boolean; received?: number; unit?: string },
): Promise<SoldLine> {
  const saleId = randomUUID();
  const lineId = randomUUID();
  await db(
    `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date, source_system,
                        external_id, payload_hash, created_by)
     VALUES ($1, $2, $3, 'USD', 1, $4::timestamptz, ($4::timestamptz AT TIME ZONE 'UTC')::date, 'rtv54', $1::uuid::text, 'h', $5)`,
    [saleId, TENANT_A, STORE_A_X, ago(at), ACTOR],
  );
  await db(
    `INSERT INTO sale_lines (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount,
                             tax_amount, unit, tenant_product_ref)
     VALUES ($1, $2, $3, $4, 'l', 1, 'USD', $5::numeric, 1, 0, $6, $7)`,
    [lineId, saleId, TENANT_A, STORE_A_X, quantity, opts.unit ?? "ea", productId],
  );
  if (opts.effect) {
    await move(productId, `-${quantity}`, {
      at,
      received: opts.received ?? at,
      type: "outbound",
      event: "sale",
      ref: saleId,
      line: lineId,
    });
  }
  return { saleId, lineId };
}

async function voidSale(productId: string, sold: SoldLine, quantity: string, at: number, effect: boolean): Promise<void> {
  const id = randomUUID();
  await db(
    `INSERT INTO sale_voids (id, sale_id, tenant_id, store_id, voided_at, business_date, source_system, external_id, payload_hash, created_by)
     VALUES ($1, $2, $3, $4, $5::timestamptz, ($5::timestamptz AT TIME ZONE 'UTC')::date, 'rtv54', $1::uuid::text, 'h', $6)`,
    [id, sold.saleId, TENANT_A, STORE_A_X, ago(at), ACTOR],
  );
  if (effect) await move(productId, quantity, { at, type: "inbound", event: "sale_void", ref: id, line: sold.lineId });
}

async function giveBack(productId: string, sold: SoldLine, quantity: string, at: number, effect: boolean): Promise<void> {
  const id = randomUUID();
  await db(
    `INSERT INTO sale_returns (id, sale_id, tenant_id, store_id, return_seq, returned_at, business_date, currency_code,
                               return_total, source_system, external_id, payload_hash, created_by)
     VALUES ($1, $2, $3, $4, 1, $5::timestamptz, ($5::timestamptz AT TIME ZONE 'UTC')::date, 'USD', 1, 'rtv54', $1::uuid::text, 'h', $6)`,
    [id, sold.saleId, TENANT_A, STORE_A_X, ago(at), ACTOR],
  );
  await db(
    `INSERT INTO sale_return_lines (id, return_id, sale_line_id, tenant_id, store_id, quantity, line_amount, returned_quantity_after)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5::numeric, 1, $5::numeric)`,
    [id, sold.lineId, TENANT_A, STORE_A_X, quantity],
  );
  if (effect) await move(productId, quantity, { at, type: "inbound", event: "sale_return", ref: id, line: sold.lineId });
}

/** An immediate count: said to be made at `at`, recorded at `recorded`, with its correction. */
async function countNow(productId: string, counted: string, at: number, recorded = at, correction?: string): Promise<string> {
  const id = randomUUID();
  await db(
    `INSERT INTO stock_counts (id, tenant_id, store_id, tenant_product_ref, counted_quantity, derived_on_hand_at_count,
                               stocking_unit, counted_at, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5::numeric, $5::numeric, 'ea', $6, $7, $8)`,
    [id, TENANT_A, STORE_A_X, productId, counted, ago(at), ACTOR, ago(recorded)],
  );
  if (correction !== undefined) await move(productId, correction, { at: recorded, type: "count_correction", countId: id });
  return id;
}

interface SessionSpec {
  readonly cut: number;
  readonly observed: readonly number[];
  readonly approved: number | null;
  readonly refusal?: string;
  /** Observations up to this one were reset by a recount. */
  readonly resetAfter?: number;
  /** The count's variance, written at approval. */
  readonly correction?: string;
}

/** A Count Session of the product alone; returns its id. */
async function countSession(productId: string, spec: SessionSpec): Promise<string> {
  const id = randomUUID();
  const approved = spec.approved === null ? null : ago(spec.approved);
  await db(
    `INSERT INTO count_sessions (id, tenant_id, store_id, state, scope_product_ids, opened_by, opened_at, cut_at, cut_watermark,
                                 cut_taken_by, submitted_by, submitted_at, approved_by, approved_at, approval_policy, self_approved)
     VALUES ($1, $2, $3, CASE WHEN $6::timestamptz IS NULL THEN 'cut_taken' ELSE 'approved' END, ARRAY[$4::uuid], $5, $7, $7, 'w', $5,
             CASE WHEN $6::timestamptz IS NULL THEN NULL ELSE $5::uuid END, $6::timestamptz,
             CASE WHEN $6::timestamptz IS NULL THEN NULL ELSE $5::uuid END, $6::timestamptz,
             CASE WHEN $6::timestamptz IS NULL THEN NULL ELSE 'strict_separation' END,
             CASE WHEN $6::timestamptz IS NULL THEN NULL ELSE false END)`,
    [id, TENANT_A, STORE_A_X, productId, ACTOR, approved, ago(spec.cut)],
  );
  const countId =
    spec.correction === undefined ? null : await countNow(productId, "1", spec.approved!, spec.approved!, spec.correction);
  await db(
    `INSERT INTO count_session_lines (session_id, tenant_id, store_id, tenant_product_ref, stocking_unit, refusal_code, stock_count_id)
     VALUES ($1, $2, $3, $4, 'ea', $5, $6)`,
    [id, TENANT_A, STORE_A_X, productId, spec.refusal ?? null, countId],
  );
  const seqs: string[] = [];
  for (const at of spec.observed) {
    const r = (await db(
      `INSERT INTO count_observations (id, session_id, tenant_id, store_id, tenant_product_ref, location_id, inventory_status,
                                       counted_quantity, stocking_unit, counted_by, counted_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, (SELECT id FROM stock_locations WHERE store_id = $3::uuid AND kind = 'primary'),
               'sellable', 1, 'ea', $5, $6)
       RETURNING seq::text`,
      [id, TENANT_A, STORE_A_X, productId, ACTOR, ago(at)],
    )) as { rows: { seq: string }[] };
    seqs.push(r.rows[0]!.seq);
  }
  if (spec.resetAfter !== undefined) {
    await db(`UPDATE count_session_lines SET reset_after_seq = $2 WHERE session_id = $1`, [id, seqs[spec.resetAfter]]);
  }
  return id;
}

async function receipt(productId: string, quantity: string, recorded: number, businessDay: number): Promise<void> {
  const id = randomUUID();
  await db(
    `INSERT INTO goods_receipts (id, tenant_id, store_id, supplier_id, supplier_name, business_date, recorded_at, currency_code, total_cost, created_by)
     VALUES ($1, $2, $3, $4, 'S', ($5::timestamptz AT TIME ZONE 'UTC')::date, $6, 'USD', 1, $7)`,
    [id, TENANT_A, STORE_A_X, SUPPLIER, ago(businessDay), ago(recorded), ACTOR],
  );
  await move(productId, quantity, { at: recorded, type: "inbound", event: "purchase_receipt", ref: id });
}

async function refusedSale(body: string, state: "open" | "written-off", soldAt: number | null = null): Promise<string> {
  const id = randomUUID();
  await db(
    `INSERT INTO sale_quarantine_items (id, tenant_id, store_id, device_id, source_system, external_id, idempotency_key,
                                        reason_kind, till_http_status, till_recorded_at, sale_body, facts_digest, state,
                                        resolved_at, write_off_note, summary_occurred_at)
     VALUES ($1, $2, $3, $4, 'rtv54', $1::uuid::text, $1::uuid::text, 'refused', 422, now(), $5::jsonb, repeat('a', 64), $6,
             CASE WHEN $6 = 'open' THEN NULL ELSE now() END, CASE WHEN $6 = 'open' THEN NULL ELSE 'n' END, $7)`,
    [id, TENANT_A, STORE_A_X, DEVICE, body, state, soldAt === null ? null : ago(soldAt)],
  );
  return id;
}

const ERP_RUN = randomUUID();
let erpPages = 0;

interface ErpRowSpec {
  /** Keyed into ERPNext then. */
  readonly at: number;
  readonly postedAt?: number;
  readonly voucherType?: string;
  readonly unit?: string;
  readonly noDetail?: boolean;
  /** The store's anchor was read then (default: long before). */
  readonly anchorAt?: number;
}

/** A stock ledger row of ERPNext, through the real import: +10 of the product's mapped item. */
async function erpRow(productId: string, o: ErpRowSpec): Promise<void> {
  if (erpPages === 0) {
    await db(
      `INSERT INTO erp_stock_import_runs (id, tenant_id, store_id, warehouse_map_id, erpnext_warehouse_ref, status,
                                          settle_seconds, overlap_seconds, ended_at)
       SELECT $1, $2, $3, m.id, 'RTV54', 'completed', 300, 3900, now()
         FROM erpnext_warehouse_map m WHERE m.tenant_id = $2::uuid AND m.store_id = $3::uuid LIMIT 1`,
      [ERP_RUN, TENANT_A, STORE_A_X],
    );
  }
  await db(
    `INSERT INTO erpnext_item_map (tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
     SELECT $1, $2::uuid, 'IT-' || $2::uuid::text, 'confirmed', 'manual', $3, now()
      WHERE NOT EXISTS (SELECT 1 FROM erpnext_item_map WHERE tenant_product_id = $2::uuid)`,
    [TENANT_A, productId, ACTOR],
  );
  const page = randomUUID();
  await db(`INSERT INTO erp_stock_import_pages (id, tenant_id, run_id, page_seq, max_rows) VALUES ($1, $2, $3, $4, 100)`, [
    page,
    TENANT_A,
    ERP_RUN,
    erpPages++,
  ]);
  const location = (await db(`SELECT id FROM stock_locations WHERE store_id = $1 AND kind = 'primary'`, [STORE_A_X])) as {
    rows: { id: string }[];
  };
  const client = await env!.admin.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT set_config('app.current_tenant', $1, true)`, [TENANT_A]);
    await ingestRows(
      client,
      {
        tenantId: TENANT_A,
        storeId: STORE_A_X,
        pageId: page,
        erpnextWarehouseRef: "RTV54",
        anchorReadAt: ago(o.anchorAt ?? 5000),
        settleSeconds: 300,
        primaryLocationId: location.rows[0]!.id,
        actorId: ACTOR,
      },
      [
        {
          ledgerEntryRef: page,
          entryIndex: 0,
          voucherType: o.voucherType ?? "Purchase Receipt",
          voucherNo: page,
          voucherDetailNo: o.noDetail === true ? null : "d",
          purpose: null,
          isReturn: false,
          returnAgainst: null,
          postingDate: ago(o.postedAt ?? o.at).slice(0, 10),
          postingTime: "10:00:00",
          creation: ago(o.at),
          isCancelled: false,
          actualQty: "10",
          stockUom: o.unit ?? "ea",
          erpnextItemRef: { doctype: "Item", name: `IT-${productId}` },
          erpnextBatchRef: null,
          hasRetailProvenance: false,
          correctionRef: null,
        },
      ],
    );
    await client.query("COMMIT");
  } catch (err: unknown) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function lostDemand(productId: string, daysAgo: number): Promise<void> {
  await db(
    `INSERT INTO lost_demand_events (id, tenant_id, store_id, client_event_id, terminal_id, operator_id, reason, item_kind,
                                     product_id, business_day, captured_at)
     VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), $3, $4, 'out_of_stock', 'product', $5,
             (now() AT TIME ZONE 'UTC')::date - $6::int, now())`,
    [TENANT_A, STORE_A_X, DEVICE, ACTOR, productId, daysAgo],
  );
}

/** Stock in, a count that agreed at -100 h, and a sale after it that lowered stock: trusted while sales lower stock. */
async function counted(): Promise<string> {
  const id = await product();
  await move(id, "50", { at: 400 });
  await countNow(id, "50", COUNTED);
  await sell(id, "5", 60, { effect: true });
  return id;
}

beforeAll(async () => {
  ajv.addSchema(contractDocument(allContracts(), "reorder-suggestions") as object, "c");
  schema = ajv.getSchema("c#/components/schemas/ConsoleReorderExplanation")!;
  try {
    env = await startPgEnv();
    await applyAllUpAndCreateAppRole(env);
    await seedConsoleCatalogFixture(env);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      dockerSkipped = true;
      // eslint-disable-next-line no-console
      console.warn(`\n[RTV-54 explanation] Docker NOT AVAILABLE: ${msg}\n`);
      return;
    }
    throw new Error(`Container start failed: ${msg}`);
  }
  await db(`INSERT INTO users (id, email) VALUES ($1, 'rtv54-actor@example.test')`, [ACTOR]);
  await db(`UPDATE stores SET created_at = now() - interval '100 days', timezone = 'UTC' WHERE tenant_id IN ($1, $2)`, [TENANT_A, TENANT_B]);
  await db(
    `INSERT INTO devices (id, tenant_id, store_id, label, token_hash) VALUES ($1, $2, $3, 'rtv54', decode(md5('rtv54'), 'hex'))`,
    [DEVICE, TENANT_A, STORE_A_X],
  );
  await db(`INSERT INTO suppliers (id, tenant_id, name, created_by) VALUES ($1, $2, 'S', $3)`, [SUPPLIER, TENANT_A, ACTOR]);
  app = await bootScopedApp(env, ExplanationHarness, undefined, { authLookupPool: env.admin });
}, 240_000);

afterAll(async () => {
  if (app) await app.close();
  if (env) await stopPgEnv(env);
}, 60_000);

function get(session: string | null, query: string): request.Test {
  const req = request(app!.getHttpServer()).get(`${PATH}${query}`);
  return session === null ? req : req.set("x-test-session", session);
}
const queryOf = (productId: string, storeId = STORE_A_X): string => `?store_id=${storeId}&product_id=${productId}`;

async function explain(productId: string, session = SES_OWNER_ALL): Promise<ConsoleReorderExplanation> {
  const res = await get(session, queryOf(productId));
  if (res.status !== 200) throw new Error(`expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  expect(res.headers["cache-control"]).toBe("no-store");
  if (!schema(res.body)) throw new Error(`contract violation: ${JSON.stringify(schema.errors)}`);
  const body = res.body as ConsoleReorderExplanation;
  // The one rule every answer keeps: no cover without trust.
  expect(body.stock.trust === "trusted").toBe(body.stock.reason === null);
  if (body.stock.trust === "not_trusted") expect(body.cover).toEqual({ state: "not_judged", daysOfCover: null });
  return body;
}
const reasonOf = async (productId: string): Promise<string | null> => (await explain(productId)).stock.reason;

const live = (name: string, fn: () => Promise<void>): void => {
  it(name, async () => {
    if (!dockerSkipped) await fn();
  });
};

describe("RTV-54 stock trust — sales do not lower stock (the default of a tenant)", () => {
  live("counted, then sold: not trusted and no days of cover, although the list still gives some", async () => {
    await salesLowerStockSince(null);
    const p = await product();
    await move(p, "50", { at: 400 });
    await countNow(p, "50", COUNTED);
    for (const h of [50, 60, 70]) await sell(p, "14", h, { effect: false });
    const body = await explain(p);
    expect(body.stock).toEqual(
      expect.objectContaining({ sellableOnHand: "50.0000", trust: "not_trusted", reason: "sales_not_lowering_stock", salesLowerStock: false }),
    );
    const list = await request(app!.getHttpServer())
      .get(`/api/v1/inventory/reorder-suggestions?limit=100&store_id=${STORE_A_X}`)
      .set("x-test-session", SES_OWNER_ALL);
    const row = (list.body as { rows: { productId: string; coverState: string; velocityPerDay: string }[] }).rows.find((r) => r.productId === p);
    expect(row?.coverState).toBe("ok");
    expect(body.pace.velocityPerDay).toBe(row?.velocityPerDay);
  });

  live("counted and not sold since: trusted, whatever was sold before the count or reached the server late", async () => {
    await salesLowerStockSince(null);
    const p = await product();
    await move(p, "50", { at: 400 });
    await sell(p, "5", 200, { effect: false });
    await countNow(p, "45", COUNTED, COUNTED, "-5");
    const body = await explain(p);
    expect(body.stock).toEqual(expect.objectContaining({ trust: "trusted", reason: null, sellableOnHand: "45.0000" }));
    expect(body.stock.lastCountedAt).toBe(ago(COUNTED));
    expect(body.cover.state).toBe("ok");
  });

  live("a void or a return after the count is enough, and a voided sale counts as a sale", async () => {
    await salesLowerStockSince(null);
    for (const change of ["void", "return", "voided-sale"] as const) {
      const p = await product();
      await move(p, "50", { at: 400 });
      const sold = await sell(p, "5", change === "voided-sale" ? 50 : 200, { effect: false });
      await countNow(p, "45", COUNTED, COUNTED, "-5");
      if (change === "return") await giveBack(p, sold, "5", 40, false);
      else await voidSale(p, sold, "5", 40, false);
      expect(await reasonOf(p)).toBe("sales_not_lowering_stock");
    }
  });
});

describe("RTV-54 stock trust — sales lower stock", () => {
  beforeEach(async () => {
    if (!dockerSkipped) await salesLowerStockSince(900);
  });

  live("counted, and every sale, void and return since is in the figure: trusted, with the list's cover", async () => {
    const p = await counted();
    const sold = await sell(p, "4", 50, { effect: true });
    await voidSale(p, sold, "4", 49, true);
    const again = await sell(p, "4", 48, { effect: true });
    await giveBack(p, again, "1", 47, true);
    const body = await explain(p);
    expect(body.stock).toEqual(
      expect.objectContaining({ trust: "trusted", reason: null, sellableOnHand: "42.0000", salesLowerStock: true }),
    );
    // 5 + 4 − 1 = 8 in 28 days; 42 ÷ (8/28) = 147.
    expect(body.pace.unitsSold).toBe("8.0000");
    expect(body.cover).toEqual({ state: "ok", daysOfCover: "147.0" });
  });

  live("no movement, a negative figure, a batch product and a product never counted", async () => {
    expect(await reasonOf(await product())).toBe("no_stock_record");
    const negative = await product();
    await move(negative, "-2", { at: 50 });
    expect(await reasonOf(negative)).toBe("negative_stock");
    const batch = await product({ tracking: "batch" });
    await move(batch, "5", { at: 50 });
    expect(await reasonOf(batch)).toBe("cannot_be_counted_yet");
    const never = await product();
    await move(never, "5", { at: 50 });
    const body = await explain(never);
    expect(body.stock.reason).toBe("never_counted");
    expect(body.stock.lastCountedAt).toBeNull();
  });

  live("a refused sale of the product that still waits, or that was written off after the count; one of another product does not count", async () => {
    const p = await counted();
    await refusedSale(JSON.stringify({ lines: [{ tenantProductRef: await product() }] }), "open");
    await refusedSale(JSON.stringify({ lines: [{ tenantProductRef: p }] }), "written-off", 120);
    expect(await reasonOf(p)).toBeNull();
    for (const soldAt of [50, null]) {
      const gone = await counted();
      await refusedSale(JSON.stringify({ lines: [{ tenantProductRef: gone }] }), "written-off", soldAt);
      expect(await reasonOf(gone)).toBe("refused_sale_written_off");
    }
    await refusedSale(JSON.stringify({ lines: [{ tenantProductRef: p.toUpperCase() }] }), "open");
    expect(await reasonOf(p)).toBe("refused_sale_waiting");
  });

  live("sold after the count but before sales began to lower stock", async () => {
    await salesLowerStockSince(70);
    const p = await product();
    await move(p, "50", { at: 400 });
    await countNow(p, "50", COUNTED);
    await sell(p, "5", 60, { effect: true });
    expect(await reasonOf(p)).toBeNull();
    // Sold before the switch and received after it: it did lower stock.
    await sell(p, "1", 85, { effect: true, received: 65 });
    expect(await reasonOf(p)).toBeNull();
    await sell(p, "5", 80, { effect: false });
    expect(await reasonOf(p)).toBe("sold_before_sales_lowered_stock");
  });

  live("a sale since the count that never lowered stock: another unit, a void or a return without its movement", async () => {
    const unit = await counted();
    await sell(unit, "1", 40, { effect: false, unit: "box" });
    expect(await reasonOf(unit)).toBe("sales_missing_from_stock");
    const voided = await counted();
    await voidSale(voided, await sell(voided, "1", 40, { effect: true }), "1", 39, false);
    expect(await reasonOf(voided)).toBe("sales_missing_from_stock");
    const returned = await counted();
    await giveBack(returned, await sell(returned, "1", 40, { effect: true }), "1", 39, false);
    expect(await reasonOf(returned)).toBe("sales_missing_from_stock");
  });

  live("a sale made before the count that arrived after it was taken off twice; a later void does not settle it", async () => {
    const p = await counted();
    const late = await sell(p, "3", 120, { effect: true, received: 90 });
    expect(await reasonOf(p)).toBe("recorded_after_the_count");
    await voidSale(p, late, "3", 80, true);
    expect(await reasonOf(p)).toBe("recorded_after_the_count");
  });

  live("goods dated on or before the count's day but entered after it; goods dated later are fine", async () => {
    const after = await counted();
    await receipt(after, "10", 30, 30);
    expect(await reasonOf(after)).toBeNull();
    const before = await counted();
    await receipt(before, "10", 30, 130);
    expect(await reasonOf(before)).toBe("recorded_after_the_count");
  });

  live("damaged stock on the books at an immediate count: its correction went to the sellable stock", async () => {
    const p = await product();
    await move(p, "50", { at: 400 });
    await move(p, "10", { at: 390, status: "damaged" });
    // 50 counted on the shelf against 60 on the books: the sellable stock says 40.
    await countNow(p, "50", COUNTED, COUNTED, "-10");
    expect(await reasonOf(p)).toBe("counted_with_stock_not_for_sale");
    const cleared = await product();
    await move(cleared, "50", { at: 400 });
    await move(cleared, "10", { at: 390, status: "damaged" });
    await move(cleared, "-10", { at: 380, status: "damaged" });
    await countNow(cleared, "50", COUNTED);
    await move(cleared, "5", { at: 50, status: "damaged" });
    expect(await reasonOf(cleared)).toBeNull();
  });

  live("a change made in ERPNext since the count that moved no stock here, whatever the import made of it", async () => {
    const changes: ErpRowSpec[] = [
      { at: 50, unit: "Box" },
      { at: 50, voucherType: "Stock Entry" },
      { at: 50, noDetail: true },
      // Inside the store's anchor, and within its settle margin.
      { at: 50, anchorAt: 40 },
      { at: 50, anchorAt: 49.99 },
    ];
    for (const change of changes) {
      const p = await counted();
      await erpRow(p, { ...change, at: 120, ...(change.anchorAt === undefined ? {} : { anchorAt: 110 }) });
      expect(await reasonOf(p)).toBeNull();
      await erpRow(p, change);
      expect(await reasonOf(p)).toBe("erpnext_change_not_imported");
    }
  });

  live("an imported ERPNext change is in the figure, unless it is dated on or before the count's day or has no date", async () => {
    const fine = await counted();
    await erpRow(fine, { at: 40 });
    expect((await explain(fine)).stock).toEqual(expect.objectContaining({ reason: null, sellableOnHand: "55.0000" }));
    await db(`UPDATE erp_stock_import_rows SET posting_date = NULL, posting_time = NULL WHERE tenant_product_ref = $1`, [fine]);
    expect(await reasonOf(fine)).toBe("recorded_after_the_count");
    const backDated = await counted();
    await erpRow(backDated, { at: 40, postedAt: 130 });
    expect(await reasonOf(backDated)).toBe("recorded_after_the_count");
  });

  live("sales in another unit are not in the pace, so a trusted figure gets no cover", async () => {
    const p = await product();
    await move(p, "50", { at: 400 });
    await sell(p, "1", 130, { effect: false, unit: "box" });
    await countNow(p, "45", COUNTED, COUNTED, "-5");
    await sell(p, "1", 60, { effect: true });
    const body = await explain(p);
    expect(body.stock.trust).toBe("trusted");
    expect(body.pace.unitMismatchLines).toBe(1);
    expect(body.cover).toEqual({ state: "not_judged", daysOfCover: null });
  });

  live("a back-dated count: stock that moved between the stated time and the recording", async () => {
    const quiet = await product();
    await move(quiet, "50", { at: 400 });
    await countNow(quiet, "50", 110, COUNTED);
    expect(await reasonOf(quiet)).toBeNull();
    const moved = await product();
    await move(moved, "50", { at: 400 });
    await move(moved, "10", { at: 105, type: "inbound" });
    await countNow(moved, "50", 110, COUNTED, "-10");
    expect(await reasonOf(moved)).toBe("moved_while_counting");
  });

  live("the count recorded last decides, even when it is dated earlier", async () => {
    const p = await product();
    await move(p, "50", { at: 400 });
    await countNow(p, "50", 90);
    // Said to be made at -150 h, recorded at -80 h: it set the figure, and a sale fell inside it.
    await sell(p, "2", 120, { effect: true });
    await countNow(p, "50", 150, 80, "2");
    expect(await reasonOf(p)).toBe("moved_while_counting");
  });
});

describe("RTV-54 stock trust — Count Sessions", () => {
  beforeEach(async () => {
    if (!dockerSkipped) await salesLowerStockSince(900);
  });

  async function stocked(): Promise<string> {
    const p = await product();
    await move(p, "50", { at: 400 });
    return p;
  }

  live("an approved session that agreed writes no count row and still makes the figure trusted", async () => {
    const p = await stocked();
    await countSession(p, { cut: 100, observed: [99, 98], approved: 90 });
    await sell(p, "1", 95, { effect: true });
    const body = await explain(p);
    expect(body.stock.reason).toBeNull();
    expect(body.stock.lastCountedAt).toBe(ago(98));
    // Goods that moved before the cut and reached the server after it.
    await move(p, "2", { at: 120, received: 80, type: "inbound" });
    expect(await reasonOf(p)).toBe("recorded_after_the_count");
  });

  live("a session with a variance: its own correction is not taken for a movement", async () => {
    const p = await stocked();
    await countSession(p, { cut: 100, observed: [99], approved: 90, correction: "-3" });
    expect((await explain(p)).stock).toEqual(expect.objectContaining({ trust: "trusted", sellableOnHand: "47.0000" }));
  });

  live("damaged stock does not disturb a session, which counts each status", async () => {
    const p = await stocked();
    await move(p, "10", { at: 390, status: "damaged" });
    await countSession(p, { cut: 100, observed: [99], approved: 90 });
    expect(await reasonOf(p)).toBeNull();
  });

  live("a movement still being written at the cut: received before it, but not in what the cut could see", async () => {
    const p = await stocked();
    const session = await countSession(p, { cut: 100, observed: [99], approved: 90 });
    await db(`UPDATE count_sessions SET cut_snapshot = pg_current_snapshot() WHERE id = $1`, [session]);
    expect(await reasonOf(p)).toBeNull();
    await move(p, "10", { at: 101, received: 101, type: "inbound" });
    expect(await reasonOf(p)).toBe("recorded_after_the_count");
  });

  live("a session not approved, or one that refused the product, is no count", async () => {
    const open = await stocked();
    await countSession(open, { cut: 100, observed: [99], approved: null });
    expect(await reasonOf(open)).toBe("never_counted");
    const refusedLine = await stocked();
    await countSession(refusedLine, { cut: 100, observed: [99], approved: 90, refusal: "count_line_unmapped" });
    expect(await reasonOf(refusedLine)).toBe("never_counted");
  });

  live("a sale between the cut and the shelf count", async () => {
    const p = await stocked();
    await countSession(p, { cut: 100, observed: [96], approved: 90 });
    await sell(p, "1", 98, { effect: true });
    expect(await reasonOf(p)).toBe("moved_while_counting");
  });

  live("shelves counted before the cut, with stock moving in between; a reset observation is ignored", async () => {
    const p = await stocked();
    await move(p, "5", { at: 105, type: "inbound" });
    await countSession(p, { cut: 100, observed: [110], approved: 90 });
    expect(await reasonOf(p)).toBe("moved_while_counting");
    const reset = await stocked();
    await move(reset, "5", { at: 105, type: "inbound" });
    await countSession(reset, { cut: 100, observed: [110, 99], approved: 90, resetAfter: 0 });
    expect(await reasonOf(reset)).toBeNull();
  });

  live("an immediate count between the cut and the approval: the session's correction went on top of it", async () => {
    const p = await stocked();
    await countNow(p, "47", 95, 95, "-3");
    await countSession(p, { cut: 100, observed: [99], approved: 90, correction: "-3" });
    expect(await reasonOf(p)).toBe("recorded_after_the_count");
  });

  live("a late sale a person approved a compensation for is settled", async () => {
    const p = await stocked();
    const session = await countSession(p, { cut: 100, observed: [99], approved: 90, correction: "-3" });
    await sell(p, "2", 120, { effect: true, received: 85 });
    expect(await reasonOf(p)).toBe("recorded_after_the_count");
    const late = `(SELECT id FROM stock_movements WHERE tenant_product_ref = $4 AND event_type = 'sale')`;
    await db(
      `INSERT INTO count_late_event_findings (id, tenant_id, store_id, session_id, tenant_product_ref, assessment, quantity,
                                              event_type, event_reference, source_system, external_id, effect_id, oversell_risk,
                                              erp_stamp, detected_in_state)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 'understated', 2, 'sale', 'r', 's', 'e', ${late}, false, now(), 'approved')`,
      [TENANT_A, STORE_A_X, session, p],
    );
    const back = await move(p, "2", { at: 80, type: "adjustment", event: "adjustment" });
    await db(
      `INSERT INTO count_late_compensations (id, tenant_id, store_id, session_id, tenant_product_ref, late_effect_id, count_effect_id,
                                             compensation_effect_id, quantity, absorbing_document_ref, reason, approved_by,
                                             idempotency_key, evidence)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, ${late},
               (SELECT id FROM stock_movements WHERE tenant_product_ref = $4 AND movement_type = 'count_correction'),
               $5, 2, 'd', 'r', $6, repeat('b', 64), '{}')`,
      [TENANT_A, STORE_A_X, session, p, back, ACTOR],
    );
    expect((await explain(p)).stock).toEqual(expect.objectContaining({ reason: null, sellableOnHand: "47.0000" }));
  });
});

describe("RTV-54 what the records show", () => {
  beforeEach(async () => {
    if (!dockerSkipped) await salesLowerStockSince(900);
  });
  const days = (d: number): number => d * 24;

  /** `lines` sale lines of one unit `d` days ago, repeated over `ds`. */
  async function sellOn(p: string, ds: readonly number[], quantity: string): Promise<void> {
    for (const d of ds) await sell(p, quantity, days(d), { effect: true });
  }

  live("selling faster: 1.5 times the earlier pace exactly, five lines on each side", async () => {
    // Earlier: 5 lines × 6 = 30 in 21 days. Recent: 5 lines × 3 = 15 in 7 days = 1.5 times.
    const at = await product();
    await sellOn(at, [10, 12, 14, 16, 18], "6");
    await sellOn(at, [2, 3, 4, 5, 6], "3");
    const body = await explain(at);
    expect(body.causes).toContain("selling_faster");
    expect(body.pace.recent).toEqual(expect.objectContaining({ days: 7, unitsSold: "15.0000", perDay: "2.1429" }));
    expect(body.pace.earlier).toEqual(expect.objectContaining({ days: 21, unitsSold: "30.0000", perDay: "1.4286" }));

    const below = await product();
    await sellOn(below, [10, 12, 14, 16, 18], "6");
    await sellOn(below, [2, 3, 4, 5, 6], "2.9");
    expect((await explain(below)).causes).not.toContain("selling_faster");

    const units = await product();
    await sellOn(units, [10, 12, 14, 16, 18], "6");
    await sellOn(units, [2, 3, 4, 5, 6], "9");
    expect((await explain(units)).causes).toContain("selling_faster");
    await sell(units, "1", days(15), { effect: false, unit: "box" });
    expect((await explain(units)).causes).not.toContain("selling_faster");

    const fewLines = await product();
    await sellOn(fewLines, [10, 12, 14, 16], "1");
    await sellOn(fewLines, [2, 3, 4, 5, 6], "9");
    expect((await explain(fewLines)).causes).not.toContain("selling_faster");

    await lostDemand(at, 15);
    expect((await explain(at)).causes).not.toContain("selling_faster");
  });

  live("left without a sale: a fifth of what went out, and only when sales lowered stock all along", async () => {
    const p = await product();
    await move(p, "100", { at: days(40), type: "inbound" });
    await sellOn(p, [3], "8");
    await move(p, "-1", { at: days(3) });
    expect((await explain(p)).causes).not.toContain("left_without_a_sale");
    await move(p, "-1", { at: days(4), type: "transfer_out" });
    const body = await explain(p);
    expect(body.causes).toContain("left_without_a_sale");
    expect(body.movements.kinds).toEqual([
      { kind: "transfer_out", quantity: "-1.0000", count: 1 },
      { kind: "removed_by_hand", quantity: "-1.0000", count: 1 },
    ]);
    await salesLowerStockSince(days(20));
    expect((await explain(p)).causes).not.toContain("left_without_a_sale");
  });

  /** A move inside the store, as the position writer records it: one event, stock out of one place and into another. */
  async function moveInside(p: string, quantity: string, at: number, toStatus: string | null): Promise<void> {
    const event = randomUUID();
    const primary = `(SELECT id FROM stock_locations WHERE store_id = $3::uuid AND kind = 'primary')`;
    const other = randomUUID();
    if (toStatus === null) {
      await db(`INSERT INTO stock_locations (id, tenant_id, store_id, code, name, kind) VALUES ($1, $2, $3, 'B1', 'Back', 'storage')`, [
        other,
        TENANT_A,
        STORE_A_X,
      ]);
    }
    await db(
      `INSERT INTO inventory_position_events (id, tenant_id, store_id, kind, tenant_product_ref, quantity, stocking_unit,
                                              from_location_id, to_location_id, from_status, to_status, reason_code,
                                              command_fingerprint, created_by)
       VALUES ($1, $2, $3, $4, $5, $6::numeric, 'ea', ${primary}, COALESCE($7::uuid, ${primary}), 'sellable', $8, $9,
               md5($1::uuid::text) || md5($1::uuid::text), $10)`,
      [
        event,
        TENANT_A,
        STORE_A_X,
        toStatus === null ? "relocation" : "status_move",
        p,
        quantity,
        toStatus === null ? other : null,
        toStatus ?? "sellable",
        toStatus === null ? null : "quality_hold",
        ACTOR,
      ],
    );
    await move(p, `-${quantity}`, { at, event: "adjustment", ref: event });
    await move(p, quantity, { at, event: "adjustment", ref: event, status: toStatus ?? "sellable" });
  }

  live("a move between two places of the store neither left nor arrived; stock put on hold has its own kind", async () => {
    const p = await product();
    await move(p, "100", { at: days(40), type: "inbound" });
    await sellOn(p, [3], "8");
    await moveInside(p, "50", days(2), null);
    const moved = await explain(p);
    expect(moved.causes).toEqual(["no_recent_delivery"]);
    expect(moved.movements.kinds).toEqual([]);
    expect(moved.movements.lastReceived?.quantity).toBe("100.0000");
    await moveInside(p, "20", days(2), "quality_hold");
    const held = await explain(p);
    expect(held.causes).toEqual(["no_recent_delivery"]);
    expect(held.movements.kinds).toEqual([{ kind: "taken_off_sale", quantity: "-20.0000", count: 1 }]);
    expect(held.movements.lastReceived?.quantity).toBe("100.0000");
  });

  live("no recent delivery: sold, and nothing came in during the window; stock not for sale is left out", async () => {
    const p = await product();
    await move(p, "100", { at: days(40), type: "inbound" });
    await sellOn(p, [3], "8");
    await move(p, "4", { at: days(2), type: "inbound", status: "damaged" });
    const body = await explain(p);
    expect(body.causes).toEqual(["no_recent_delivery"]);
    expect(body.movements.kinds).toEqual([]);
    expect(body.movements.lastReceived).toEqual({ at: ago(days(40)), kind: "added_by_hand", quantity: "100.0000" });
    await receipt(p, "10", days(2), days(2));
    const received = await explain(p);
    expect(received.causes).toEqual([]);
    expect(received.movements.lastReceived).toEqual({ at: ago(days(2)), kind: "supplier_receipt", quantity: "10.0000" });
  });

  live("a store with a short history compares no pace", async () => {
    await salesLowerStockSince(days(10));
    const p = await product();
    await move(p, "10", { at: days(5) });
    const body = await explain(p);
    expect(body.pace.recent).toBeNull();
    expect(body.pace.earlier).toBeNull();
    expect(body.pace.coveredDays).toBeLessThan(28);
  });
});

describe("RTV-54 access", () => {
  const code = (res: request.Response): string => (res.body as { error: { code: string } }).error.code;

  live("needs a session, a role and the store's scope; every refusal of a role, store or product is the same 404", async () => {
    await salesLowerStockSince(null);
    const p = await product();
    await move(p, "5", { at: 50 });
    expect((await get(null, queryOf(p))).status).toBe(401);
    expect((await get(null, queryOf(p)).set("Authorization", `Bearer ${DASHBOARD_TOKEN}`)).status).toBe(401);
    for (const session of [SES_MANAGER, SES_ADMIN_SPEC]) expect((await explain(p, session)).stock.reason).toBe("never_counted");
    const foreign = await product({ tenantId: TENANT_B });
    const inactive = await product({ active: false });
    const refusals = [
      await get(SES_STAFF, queryOf(p)),
      // Its store scope is another store.
      await get(SES_MANAGER_ACTIVE, queryOf(p)),
      await get(SES_OWNER_ALL, queryOf(p, STORE_B_X)),
      await get(SES_OWNER_ALL, queryOf(p, S_DELETED)),
      await get(SES_OWNER_ALL, queryOf(p, NON_EXISTENT)),
      await get(SES_OWNER_ALL, queryOf(NON_EXISTENT)),
      await get(SES_OWNER_ALL, queryOf(foreign)),
      await get(SES_OWNER_ALL, queryOf(inactive)),
    ];
    for (const res of refusals) {
      expect(res.status).toBe(404);
      expect((res.body as { error: object }).error).toEqual(expect.objectContaining({ code: "not_found", message: "Not Found" }));
    }
  });

  live("both keys are required, once, and nothing else is accepted", async () => {
    const p = NON_EXISTENT;
    for (const q of ["", `?store_id=${STORE_A_X}`, `?product_id=${p}`, `${queryOf(p)}&limit=5`, `${queryOf(p)}&store_id=${STORE_A_X}`, `?store_id=x&product_id=${p}`]) {
      const res = await get(SES_OWNER_ALL, q);
      expect([res.status, code(res)]).toEqual([400, "validation_error"]);
    }
  });
});
