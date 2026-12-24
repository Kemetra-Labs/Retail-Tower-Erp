/**
 * RTV-64 — the stock answer against the REAL reads (Testcontainers Postgres, every migration, the NOBYPASSRLS
 * `app_test` pool): the feature, its evidence builder and the AiGateway over the services the Console reads. Every
 * figure an answer shows equals the one the Reorder list, the Low stock list and the explanation of the product return
 * over HTTP, for figures that can be trusted and figures that cannot. Entitlement and budget are allowing fakes: the
 * ledger is proven by `manager-sales.db.integration.spec.ts`, the same Gateway.
 *
 * Docker policy: HARD failure (`startPgEnv`).
 */
import "reflect-metadata";

import { Module, type INestApplication } from "@nestjs/common";
import request from "supertest";

import { AiGateway } from "../../../src/ai/gateway/ai-gateway.service";
import { MST_FEATURE_ID } from "../../../src/ai/manager-stock/mst.constants";
import { ManagerStockEvidenceBuilder } from "../../../src/ai/manager-stock/mst.evidence";
import { managerStockFeature } from "../../../src/ai/manager-stock/mst.feature";
import { ManagerStockOutcomes } from "../../../src/ai/manager-stock/mst.outcomes";
import type { ManagerStockAnswer } from "../../../src/ai/manager-stock/mst.output";
import type { ResolvedContext } from "../../../src/context/types";
import { InventoryErpStockGapsModule } from "../../../src/erp-sync/inventory-erp-stock-gaps.module";
import { ConsoleLowStockService, ConsoleReorderSuggestionsService, ReorderExplanationService, StockAnswerReadsModule } from "../../../src/inventory/stock-answer-reads.module";
import { InventoryPurchaseDatesModule } from "../../../src/purchasing/inventory-purchase-dates.module";
import { InventoryOpenQuarantineModule } from "../../../src/sales/inventory-open-quarantine.module";
import { InventorySalesHistoryModule } from "../../../src/sales/inventory-sales-history.module";
import { InventoryStoreDirectoryModule } from "../../../src/stores/inventory-store-directory.module";
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../../_helpers/postgres-container";
import { STORE_A_X, STORE_A_Y, TENANT_A } from "../../catalog/__support__/isolation-harness";
import { seedConsoleCatalogFixture } from "../../catalog/console-catalog/__support__/console-catalog-fixture";
import { bootScopedApp, SES_OWNER_ALL } from "../../catalog/erpnext-reconciliation/__support__/read-store-scope";
import { validateStockResponse } from "../eval/manager-stock/mst.schema";

const uuid = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const ACTOR = uuid("6400e001");
const LIST = "/api/v1/inventory/reorder-suggestions";
const [FAST, ENOUGH, NEVER, NOT_IN_STOCK, FASTER, OTHER_UNIT, FOREIGN] = [uuid("64000001"), uuid("64000002"), uuid("64000003"), uuid("64000004"), uuid("64000005"), uuid("64000006"), uuid("640000ff")];

type Row = Record<string, unknown> & { productId: string; trust: { state: string; reason: string | null; lastCountedAt: string | null } };

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let gateway: AiGateway;
let seq = 0;
const sql = (text: string, values: unknown[] = []) => env!.admin.query(text, values);
const nextId = (): string => uuid(`6401${(++seq).toString(16).padStart(8, "0")}`);

/** `sold` goods 10 days ago (so before the count), `stock` counted 2 days ago unless `counted` is false. */
async function seedProduct(p: string, name: string, o: { stock: string; sold: string; unit?: string; counted?: boolean }): Promise<void> {
  await sql(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, is_active, created_by, updated_by) VALUES ($1, $2, $3, 'standard', true, $4, $4)`,
    [p, TENANT_A, name, ACTOR],
  );
  await sql(
    `INSERT INTO stock_movements (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, occurred_at, received_at,
                                  created_by, origin, stock_location_id, inventory_status)
     VALUES ($1, $2, $3::uuid, 'inbound', $4::numeric, 'ea', $5, now() - interval '40 days', now() - interval '40 days', $6, 'retail',
             (SELECT id FROM stock_locations WHERE store_id = $3::uuid AND kind = 'primary'), 'sellable')`,
    [nextId(), TENANT_A, STORE_A_X, o.stock, p, ACTOR],
  );
  await soldAgo(p, o.sold, "10 days", o.unit);
  if (o.counted === false) return;
  await sql(
    `INSERT INTO stock_counts (id, tenant_id, store_id, tenant_product_ref, counted_quantity, derived_on_hand_at_count, stocking_unit,
                               counted_at, created_at, created_by)
     VALUES ($1, $2, $3, $4, $5::numeric, $5::numeric, 'ea', now() - interval '2 days', now() - interval '2 days', $6)`,
    [nextId(), TENANT_A, STORE_A_X, p, o.stock, ACTOR],
  );
}

/** A sale that wrote no stock movement: it matters to trust only after the count. */
async function soldAgo(p: string, quantity: string, ago: string, unit = "ea"): Promise<void> {
  const sale = nextId();
  await sql(
    `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, received_at, business_date, source_system, external_id,
                        payload_hash, created_by)
     VALUES ($1::uuid, $2, $3, 'USD', 1, now() - $4::interval, now() - $4::interval, ((now() - $4::interval) AT TIME ZONE 'Africa/Cairo')::date,
             'rtv64', $1::uuid::text, 'h', $5)`,
    [sale, TENANT_A, STORE_A_X, ago, ACTOR],
  );
  await sql(
    `INSERT INTO sale_lines (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount, tax_amount, unit, tenant_product_ref)
     VALUES ($1, $2, $3, $4, 'line', 1, 'USD', $5::numeric, 1, 0, $7, $6)`,
    [nextId(), sale, TENANT_A, STORE_A_X, quantity, p, unit],
  );
}

@Module({
  imports: [
    StockAnswerReadsModule,
    InventoryStoreDirectoryModule,
    InventorySalesHistoryModule,
    InventoryOpenQuarantineModule,
    InventoryErpStockGapsModule,
    InventoryPurchaseDatesModule,
  ],
})
class ReadsHarness {}

const outcomes = new ManagerStockOutcomes();

beforeAll(async () => {
  env = await startPgEnv();
  await applyAllUpAndCreateAppRole(env);
  await seedConsoleCatalogFixture(env);
  await sql(`INSERT INTO users (id, email) VALUES ($1, 'rtv64-actor@example.test')`, [ACTOR]);
  await sql(`UPDATE stores SET created_at = now() - interval '200 days', timezone = 'Africa/Cairo' WHERE tenant_id = $1`, [TENANT_A]);
  await sql(
    `INSERT INTO tenant_inventory_settings (tenant_id, sale_effects_activated_at, sale_effects_activated_by, updated_by) VALUES ($1, now() - interval '100 days', $2, $2)`,
    [TENANT_A, ACTOR],
  );
  await seedProduct(FAST, "RTV64 fast", { stock: "10", sold: "140" });
  await seedProduct(FASTER, "RTV64 faster", { stock: "4", sold: "280" });
  await seedProduct(OTHER_UNIT, "RTV64 sold by the box", { stock: "5", sold: "40", unit: "box" });
  await seedProduct(ENOUGH, "RTV64 enough", { stock: "9000", sold: "28" });
  await seedProduct(NEVER, "RTV64 never counted", { stock: "10", sold: "140", counted: false });
  await seedProduct(NOT_IN_STOCK, "RTV64 sale not in stock", { stock: "10", sold: "140" });
  await soldAgo(NOT_IN_STOCK, "3", "1 day");
  for (const p of [FAST, NEVER]) {
    await sql(
      `INSERT INTO product_stock_levels (id, tenant_id, product_id, store_id, reorder_level, critical_level, created_by, updated_by) VALUES ($1, $2, $3, NULL, 50, 20, $4, $4)`,
      [nextId(), TENANT_A, p, ACTOR],
    );
  }
  app = await bootScopedApp(env, ReadsHarness, undefined, { authLookupPool: env.admin });
  gateway = new AiGateway({
    features: [managerStockFeature],
    entitlement: {
      check: async () => ({ allowed: true }),
      reserve: async () => ({ allowed: true, reservationId: nextId(), entitlementVersion: 1, runnable: true }),
      settle: async () => undefined,
      reservationTtlMs: 900_000,
    },
    budget: { check: async () => ({ allowed: true }) },
    evidence: new ManagerStockEvidenceBuilder(
      app.get(ReorderExplanationService, { strict: false }),
      app.get(ConsoleReorderSuggestionsService, { strict: false }),
      app.get(ConsoleLowStockService, { strict: false }),
      outcomes,
    ),
    routes: [],
    providers: [],
    runtime: { isEnabled: () => true, isProduction: () => false },
    metrics: { recordRun: () => undefined, recordProviderCall: () => undefined },
  });
}, 240_000);

afterAll(async () => {
  if (app) await app.close();
  if (env) await stopPgEnv(env);
}, 60_000);

function run(params: Record<string, unknown>, storeAccess: ResolvedContext["storeAccess"] = { kind: "all" }, correlationId = nextId()) {
  const storeIds = (params["storeIds"] as string[] | undefined) ?? [STORE_A_X];
  const ctx: ResolvedContext = { userId: ACTOR, tenantId: TENANT_A, storeId: null, isPlatformAdmin: false, source: "session", storeAccess };
  return gateway.run<ManagerStockAnswer>(MST_FEATURE_ID, { ctx, storeIds, correlationId, idempotencyKey: `rtv64-${correlationId}`, params: { locale: "en", ...params, storeIds } });
}
async function answer(params: Record<string, unknown>): Promise<ManagerStockAnswer> {
  const result = await run(params);
  if (result.kind !== "ok") throw new Error(`no answer: ${JSON.stringify(result)}`);
  expect(validateStockResponse(result.output).errors).toBe("");
  return result.output;
}
async function httpGet<T>(url: string): Promise<T> {
  const res = await request(app!.getHttpServer()).get(url).set("x-test-session", SES_OWNER_ALL);
  if (res.status !== 200) throw new Error(`expected 200, got ${String(res.status)}: ${JSON.stringify(res.body)}`);
  return res.body as T;
}

type Shown = Record<string, unknown>;
/** The rows of the tables that have `column`, each as path -> value (`<ns>:<store>:<product>:` cut off). */
const shownRows = (a: ManagerStockAnswer, column: string): Shown[] =>
  a.blocks.flatMap((b) => (b.type === "table" && b.columns.includes(column) ? b.rows.map((row) => Object.fromEntries(row.map((c) => [c.ref.split(":").slice(3).join(":"), c.value]))) : []));
const statements = (a: ManagerStockAnswer): string[] => a.blocks.flatMap((b) => (b.type === "statement" ? [b.key] : []));
/** The same fields of a row of the wire, a nested one by its dotted path. */
const wireFields = (row: Row, shown: Shown): Shown =>
  Object.fromEntries(Object.keys(shown).map((path) => [path, path.split(".").reduce<unknown>((v, key) => (v as Record<string, unknown>)[key], row)]));

describe("RTV-64 the stock answer and the Console's own reads", () => {
  it("what to reorder: the trusted rows of the list with a suggestion, and the untrusted ones apart, field by field", async () => {
    const { rows } = await httpGet<{ rows: Row[] }>(`${LIST}?limit=100&store_id=${STORE_A_X}`);
    const a = await answer({ question: "What should I order?" });
    const toReorder = shownRows(a, "suggested");
    const untrusted = shownRows(a, "reason");
    // In the list's own order.
    expect(toReorder.map((r) => r["productName"])).toEqual(["RTV64 faster", "RTV64 fast"]);
    expect(toReorder.map((r) => r["productName"])).toEqual(rows.filter((r) => r.trust.state === "trusted" && Number(r["suggestedQuantity"]) > 0).map((r) => r["productName"]));
    expect(untrusted.map((r) => r["productName"])).toEqual(expect.arrayContaining(["RTV64 never counted", "RTV64 sale not in stock"]));

    const paceUnknown = shownRows(a, "covered_days");
    expect(paceUnknown.map((r) => r["productName"])).toContain("RTV64 sold by the box");
    expect(a.notices).toContain("other_units_not_counted");

    const ofProduct = (shown: Shown): Row => rows.find((r) => r["productName"] === shown["productName"])!;
    for (const shown of [...toReorder, ...untrusted, ...paceUnknown]) expect(shown).toEqual(wireFields(ofProduct(shown), shown));
    expect(toReorder).toHaveLength(rows.filter((r) => r.trust.state === "trusted" && Number(r["suggestedQuantity"]) > 0).length);
    expect(untrusted).toHaveLength(rows.filter((r) => r.trust.state !== "trusted").length);
    expect(untrusted.length).toBeLessThanOrEqual(20);
    for (const shown of untrusted) expect(Object.keys(shown)).not.toEqual(expect.arrayContaining(["daysOfCover"]));
    expect((await answer({ templateId: "ST-04" })).blocks).toEqual(expect.arrayContaining([expect.objectContaining({ type: "table" })]));
    expect(shownRows(await answer({ templateId: "ST-04" }), "reason")).toEqual(untrusted);
  });

  it.each([
    ["a trusted product", FAST, "mst.st01.days_left", null],
    ["a product with enough", ENOUGH, "mst.st01.days_left", null],
    ["a product sold in another unit only", OTHER_UNIT, "mst.st01.no_recent_sales", null],
    ["a product never counted", NEVER, "mst.st01.not_trusted", "never_counted"],
    ["a product with a sale that is not in stock", NOT_IN_STOCK, "mst.st01.not_trusted", "sales_not_in_stock"],
  ])("%s: the answer is its explanation, field by field", async (_label, productId, headline, reason) => {
    const wire = await httpGet<Row & { causes: Shown[]; movements: Shown[] }>(`${LIST}/${productId}/explanation?store_id=${STORE_A_X}`);
    const a = await answer({ productId, question: "Why is this product running out?" });
    expect(statements(a)[0]).toBe(headline);
    expect(wire.trust.reason).toBe(reason);
    const [figures] = shownRows(a, "last_counted_at");
    expect(figures).toEqual(wireFields(wire, figures!));
    expect(figures!["daysOfCover"] === null).toBe(headline !== "mst.st01.days_left");
    const tableOf = (column: string): Shown[] => shownRows(a, column).map((r) => Object.fromEntries(Object.entries(r).map(([path, v]) => [path.split(":").at(-1)!, v])));
    expect(tableOf("cause")).toEqual(wire.causes);
    expect(tableOf("movement")).toEqual(wire.movements);
    expect(a.notices.includes("figure_not_trusted")).toBe(reason !== null);
  });

  it("below the reorder level: the Low stock list's rows, counts and trust", async () => {
    const wire = await httpGet<{ items: Row[]; belowReorderCount: number; criticalCount: number; evaluatedCount: number }>(`/api/v1/inventory/low-stock?store_id=${STORE_A_X}`);
    const a = await answer({ question: "What is below its reorder level?" });
    const rows = shownRows(a, "band");
    expect(rows.map((r) => r["productName"])).toEqual(wire.items.map((i) => i["productName"]));
    rows.forEach((shown, i) => expect(shown).toEqual(wireFields(wire.items[i]!, shown)));
    const [counts] = a.blocks.flatMap((b) => (b.type === "table" && b.columns.includes("below_level") ? b.rows : []));
    expect(counts!.map((c) => c.value).slice(0, 3)).toEqual([wire.evaluatedCount, wire.belowReorderCount, wire.criticalCount]);
    expect(rows.map((r) => r["trust.reason"]).sort()).toEqual([null, "never_counted"].sort());
  });

  it("a store with nothing says nothing is listed; it never borrows another store's rows", async () => {
    const a = await answer({ storeIds: [STORE_A_Y], templateId: "ST-02" });
    expect(JSON.stringify(a)).not.toContain("RTV64");
    const { rows } = await httpGet<{ rows: Row[] }>(`${LIST}?limit=100&store_id=${STORE_A_Y}`);
    expect(rows).toEqual([]);
    expect(a.blocks).toEqual([{ type: "statement", key: "mst.st02.none", slots: {} }]);
  });

  it("a store outside the caller's grant and a foreign product end without an answer", async () => {
    const other: ResolvedContext["storeAccess"] = { kind: "specific", storeIds: [STORE_A_Y] };
    expect(await run({ templateId: "ST-02" }, other)).toMatchObject({ kind: "fallback", reason: "store_out_of_scope" });
    const id = nextId();
    expect(await run({ templateId: "ST-01", productId: FOREIGN }, { kind: "all" }, id)).toMatchObject({ kind: "fallback", reason: "evidence_unavailable" });
    expect(outcomes.take(id)).toBe("not_found");
  });
});
