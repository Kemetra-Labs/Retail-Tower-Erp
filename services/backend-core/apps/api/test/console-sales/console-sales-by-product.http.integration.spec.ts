/**
 * RTV-167 — the console sales by product over HTTP against real Postgres (Testcontainers, every
 * migration, the NOBYPASSRLS `app_test` pool) and the real module graph; only cookie authentication
 * is faked. Figures, the agreement with `consoleGetSalesSummary`, scope, pages and audit.
 *
 * Docker policy (`console-http-harness.ts`): HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import type { ValidateFunction } from "ajv";
import type request from "supertest";

import { STORE_A_X, STORE_A_Y, STORE_B_X } from "../catalog/__support__/isolation-harness";
import { SES_OWNER_ALL, SES_OWNER_SPEC } from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import { DASHBOARD_TOKEN, SES_MANAGER, SES_STAFF } from "./__support__/console-sales-fixture";
import { expectValid, useConsoleHttpHarness, type Query } from "./__support__/console-http-harness";
import { BREAD, MILK, seedSalesByProductFixture } from "./__support__/console-sales-by-product-fixture";

const PATH = "/api/v1/sales-by-product";
const SUMMARY_PATH = "/api/v1/sales-summary";

interface Item {
  productRef: string | null;
  inCatalog: boolean;
  name: string;
  unit: string;
  soldQuantity: string;
  returnedQuantity: string;
  netQuantity: string;
  netValue: string;
}
interface Body {
  scope: string;
  storeRef: string | null;
  totals: Array<{ currencyCode: string; productsNetValue: string; otherAdjustments: string; legacyRefunds: string; netSales: string }>;
  payments: Array<{ method: string; received: string; givenBack: string; net: string }>;
  items: Item[];
  nextCursor: string | null;
}

const http = useConsoleHttpHarness({
  label: "RTV-167 sales by product",
  contractId: "console-sales-by-product.openapi",
  seed: seedSalesByProductFixture,
});
let schema: ValidateFunction;
beforeAll(() => {
  schema = http.schema("ConsoleSalesByProduct");
});

const get = (session: string | null, query: Query): request.Test => http.get(PATH, session, query);

async function read(query: Query, session = SES_OWNER_ALL): Promise<Body> {
  const res = await get(session, query);
  if (res.status !== 200) throw new Error(`by product ${res.status}: ${JSON.stringify(res.body)}`);
  expect(res.headers["cache-control"]).toBe("no-store");
  expectValid(schema, res.body);
  return res.body as Body;
}

const day = (date: string): Query => ({ store_id: STORE_A_X, from: date, to: date });
const shape = (b: Body): string[][] => b.items.map((i) => [i.name, i.unit, i.soldQuantity, i.returnedQuantity, i.netQuantity, i.netValue]);

describe("RTV-167 sales by product — figures", () => {
  it("lists products by value, keeps units apart, shows an unknown item and leaves voids out", async () => {
    if (http.skip()) return;
    const body = await read(day("2026-08-10"));
    expect(shape(body)).toEqual([
      ["Milk 1L", "carton", "1", "0", "1", "100.0000"],
      ["Milk 1L", "unit", "3", "0", "3", "30.0000"],
      ["Bread", "unit", "3", "0", "3", "15.0000"],
      ["Loose candy", "unit", "1", "0", "1", "2.0000"],
    ]);
    expect(body.items.map((i) => i.productRef)).toEqual([MILK, MILK, BREAD, null]);
    expect(body.items.map((i) => i.inCatalog)).toEqual([true, true, true, false]);
    expect(body.totals).toEqual([
      { currencyCode: "EGP", productsNetValue: "147.0000", otherAdjustments: "0.0000", legacyRefunds: "0.0000", netSales: "147.0000" },
    ]);
    expect(body.payments).toEqual([
      { currencyCode: "EGP", method: "cash", received: "137.0000", givenBack: "0.0000", net: "137.0000" },
      { currencyCode: "EGP", method: "card_external", received: "10.0000", givenBack: "0.0000", net: "10.0000" },
    ]);
  });

  it("puts a sale after the store's midnight on the next day, and an on-account sale under on_account", async () => {
    if (http.skip()) return;
    const body = await read(day("2026-08-11"));
    expect(shape(body)).toEqual([["Milk 1L", "unit", "1", "0", "1", "10.0000"]]);
    expect(body.payments).toEqual([
      { currencyCode: "EGP", method: "on_account", received: "10.0000", givenBack: "0.0000", net: "10.0000" },
    ]);
  });

  it("takes a return off on the day it was made", async () => {
    if (http.skip()) return;
    const body = await read(day("2026-08-12"));
    expect(shape(body)).toEqual([["Milk 1L", "unit", "0", "1", "-1", "-10.0000"]]);
    expect(body.totals[0]).toMatchObject({ productsNetValue: "-10.0000", netSales: "-10.0000" });
    expect(body.payments).toEqual([
      { currencyCode: "EGP", method: "cash", received: "0.0000", givenBack: "10.0000", net: "-10.0000" },
    ]);
  });

  it("adds the days of a period and the stores of the scope together", async () => {
    if (http.skip()) return;
    const body = await read({ from: "2026-08-10", to: "2026-08-12" });
    expect(body).toMatchObject({ scope: "all_in_scope", storeRef: null });
    const milkUnit = body.items.find((i) => i.productRef === MILK && i.unit === "unit");
    expect(milkUnit).toMatchObject({ soldQuantity: "11", returnedQuantity: "1", netQuantity: "10", netValue: "100.0000" });
    expect(body.totals[0]!.netSales).toBe("217.0000");
  });
});

describe("RTV-167 sales by product — agreement with the sales summary", () => {
  interface Money {
    byCurrency: Array<{ currencyCode: string; total: string }>;
  }
  const egp = (m: Money): number => Number(m.byCurrency.find((c) => c.currencyCode === "EGP")?.total ?? 0);

  async function summaryNet(date: string, store: string): Promise<number> {
    const res = await http.get(SUMMARY_PATH, SES_OWNER_ALL, { store_id: store, from: date, to: date });
    expect(res.status).toBe(200);
    const k = res.body.scopeTotals.rangeTotals as Record<"receivedSales" | "voids" | "returns" | "legacyRefunds", Money>;
    return egp(k.receivedSales) - egp(k.voids) - egp(k.returns) - egp(k.legacyRefunds);
  }

  it.each([
    ["2026-08-11", STORE_A_X],
    ["2026-08-10", STORE_A_Y],
    ["2026-10-02", STORE_A_X],
    ["2026-10-03", STORE_A_X],
    ["2026-10-04", STORE_A_X],
  ])("equals received less voids, returns and refunds on %s", async (date, store) => {
    if (http.skip()) return;
    const body = await read({ store_id: store, from: date, to: date });
    expect(Number(body.totals[0]?.netSales ?? 0)).toBe(await summaryNet(date, store));
    const t = body.totals[0];
    if (t) expect(Number(t.productsNetValue) + Number(t.otherAdjustments) - Number(t.legacyRefunds)).toBe(Number(t.netSales));
  });

  it("differs only by a void made on a later day than its sale", async () => {
    if (http.skip()) return;
    const body = await read(day("2026-08-10"));
    // The summary still counts the 20.00 sale on the 10th and its void on the 12th.
    expect(await summaryNet("2026-08-10", STORE_A_X)).toBe(Number(body.totals[0]!.netSales) + 20);
  });
});

describe("RTV-167 sales by product — scope, pages and audit", () => {
  it("never shows another tenant's or an ungranted store's sales", async () => {
    if (http.skip()) return;
    const scoped = await read({ from: "2026-08-10", to: "2026-08-10" }, SES_OWNER_SPEC);
    expect(scoped.items.map((i) => i.name)).not.toContain("B thing");
    expect(scoped.totals[0]!.netSales).toBe("147.0000");
    for (const store of [STORE_A_Y, STORE_B_X]) {
      const res = await get(SES_OWNER_SPEC, { store_id: store, from: "2026-08-10", to: "2026-08-10" });
      expect(res.status).toBe(404);
    }
    expect((await get(SES_STAFF, day("2026-08-10"))).status).toBe(404);
    expect((await get(null, day("2026-08-10"))).status).toBe(401);
    const bearer = await get(null, day("2026-08-10")).set("Authorization", `Bearer ${DASHBOARD_TOKEN}`);
    expect(bearer.status).toBe(401);
    expect((await read({ from: "2026-08-10", to: "2026-08-10" }, SES_MANAGER)).totals[0]!.netSales).toBe("217.0000");
  });

  it("pages through every row once, with the same totals on each page", async () => {
    if (http.skip()) return;
    const whole = await read(day("2026-08-10"));
    const paged: Item[] = [];
    let cursor: string | null = null;
    do {
      const page: Body = await read({ ...day("2026-08-10"), page_size: 1, ...(cursor ? { cursor } : {}) });
      expect(page.totals).toEqual(whole.totals);
      paged.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    expect(paged).toEqual(whole.items);
  });

  it("refuses a foreign cursor, a wider range than 31 days and an unknown key", async () => {
    if (http.skip()) return;
    const first = await read({ ...day("2026-08-10"), page_size: 1 });
    for (const query of [
      { ...day("2026-08-11"), page_size: 1, cursor: first.nextCursor! },
      { from: "2026-07-01", to: "2026-08-01" },
      { ...day("2026-08-10"), tenant_id: STORE_A_X },
    ]) {
      const res = await get(SES_OWNER_ALL, query);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("validation_error");
    }
    expect((await get(SES_OWNER_ALL, { from: "2026-07-02", to: "2026-08-01" })).status).toBe(200);
  });

  it("audits a read with its request and no figure", async () => {
    if (http.skip()) return;
    http.audit.payloads.length = 0;
    await read(day("2026-08-10"));
    expect(http.audit.payloads).toHaveLength(1);
    expect(http.audit.payloads[0]).toMatchObject({
      action: "console_sales.by_product_read",
      metadata: { scope: "store", store_id: STORE_A_X, from: "2026-08-10", to: "2026-08-10", continued: false },
    });
  });
});
