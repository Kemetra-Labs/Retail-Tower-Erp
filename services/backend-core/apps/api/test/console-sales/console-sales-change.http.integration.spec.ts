/**
 * RTV-145 — `consoleGetSalesChange` over HTTP against real Postgres (Testcontainers, every migration,
 * the NOBYPASSRLS `app_test` pool) and the real module graph.
 */
import "reflect-metadata";

import { STORE_A_X, STORE_B_X } from "../catalog/__support__/isolation-harness";
import { SES_ADMIN_SPEC, SES_OWNER_ALL } from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import { SES_MANAGER, SES_STAFF } from "./__support__/console-sales-fixture";
import { BREAD, MILK, STORE_Q, STORE_R, seedConsoleSalesChangeFixture } from "./__support__/console-sales-change-fixture";
import { expectValid, useConsoleHttpHarness } from "./__support__/console-http-harness";

const PATH = "/api/v1/sales-change";

const http = useConsoleHttpHarness({
  label: "rtv145-sales-change",
  contractId: "console-sales-change.openapi",
  seed: seedConsoleSalesChangeFixture,
});

const get = (session: string | null, query: Record<string, string>) => http.get(PATH, session, query);

describe("consoleGetSalesChange", () => {
  const before = process.env["CONSOLE_SALES_CHANGE_ENABLED"];
  beforeEach(() => {
    process.env["CONSOLE_SALES_CHANGE_ENABLED"] = "true";
  });
  afterAll(() => {
    if (before === undefined) delete process.env["CONSOLE_SALES_CHANGE_ENABLED"];
    else process.env["CONSOLE_SALES_CHANGE_ENABLED"] = before;
  });

  it("is off unless the deployment switches it on", async () => {
    if (http.skip()) return;
    delete process.env["CONSOLE_SALES_CHANGE_ENABLED"];
    await get(SES_OWNER_ALL, { store_id: STORE_Q }).expect(404);
    // Off answers before the query is read: a malformed one is the same 404.
    await get(SES_OWNER_ALL, { period_days: "14" }).expect(404);
    const report = await http
      .get("/api/v1/sales-by-store", SES_OWNER_ALL, { from: "2026-10-01", to: "2026-10-07", currency: "EGP" })
      .expect(200);
    expect(report.body.salesChangeAvailable).toBe(false);
  });

  it("explains the made-up shop's fall and names what went", async () => {
    if (http.skip()) return;
    const res = await get(SES_OWNER_ALL, { store_id: STORE_Q }).expect(200);
    expectValid(http.schema("ConsoleSalesChange"), res.body);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toMatchObject({ periodDays: 7, comparable: true, tillNotHeardFrom: true, storeName: "Q" });
    const [egp] = res.body.currencies;
    expect(egp).toMatchObject({
      currencyCode: "EGP",
      current: { count: 32, total: "2560.0000", averageSale: "80.0000" },
      previous: { count: 40, total: "4000.0000", averageSale: "100.0000" },
      change: "-1440.0000",
      changeRatio: "-0.3600",
      verdict: "explained",
      split: { receiptsPart: "-800.0000", basketPart: "-640.0000" },
      voided: { current: { count: 1, total: "80.0000" }, previous: { count: 0, total: "0.0000" } },
      returns: { current: { count: 1, total: "80.0000" } },
    });
    expect(egp.products.fell).toEqual([
      expect.objectContaining({ productRef: BREAD, name: "Bread", change: "-1000.0000" }),
      expect.objectContaining({
        productRef: MILK,
        name: "Milk 1L",
        change: "-440.0000",
        quantities: expect.objectContaining({ currentAveragePrice: "80.0000", previousAveragePrice: "100.0000" }),
      }),
    ]);
    expect(egp.products.notInLines).toBe("0.0000");
    expect(egp.categories.fell.map((c: { name: string | null }) => c.name)).toEqual([null, "Dairy-145"]);
    expect(http.audit.payloads.at(-1)).toMatchObject({ action: "console_sales.change_read" });
  });

  it("reads 28 days against 28", async () => {
    if (http.skip()) return;
    const res = await get(SES_OWNER_ALL, { store_id: STORE_Q, period_days: "28" }).expect(200);
    expectValid(http.schema("ConsoleSalesChange"), res.body);
    expect(res.body.currencies[0].days).toHaveLength(28);
    expect(res.body.currencies[0].verdict).toBe("no_sales_in_a_period");
    expect(res.body.currencies[0].split).toBeNull();
  });

  it("gives another tenant, another store, an unknown store and a staff role the same 404", async () => {
    if (http.skip()) return;
    const refusals = await Promise.all([
      get(SES_OWNER_ALL, { store_id: STORE_B_X }),
      get(SES_OWNER_ALL, { store_id: "0a000000-0000-7000-8000-00000000dead" }),
      get(SES_MANAGER, { store_id: STORE_Q }),
      get(SES_STAFF, { store_id: STORE_A_X }),
    ]);
    for (const res of refusals) {
      expect(res.status).toBe(404);
      expect(res.body.error).toMatchObject({ code: "not_found", message: "Not Found" });
    }
    await get(SES_MANAGER, { store_id: STORE_A_X }).expect(200);
    await get(null, { store_id: STORE_Q }).expect(401);
  });

  it("cuts the two periods on the right days, per currency", async () => {
    if (http.skip()) return;
    const res = await get(SES_OWNER_ALL, { store_id: STORE_R }).expect(200);
    expectValid(http.schema("ConsoleSalesChange"), res.body);
    expect(res.body.comparable).toBe(true);
    // A till heard yesterday, the last day of the period, raises no warning.
    expect(res.body.tillNotHeardFrom).toBe(false);
    const [egp, usd] = res.body.currencies;
    // Days 1 and 7 are the period; days 8 and 14 the one before; days 0 and 15 neither.
    expect(egp).toMatchObject({
      currencyCode: "EGP",
      current: { count: 2, total: "3.0000" },
      previous: { count: 2, total: "12.0000" },
      // Local 00:30 on the period's first day and 23:30 the day before it.
      legacyRefunds: { current: { count: 1, total: "0.5000" }, previous: { count: 1, total: "0.2500" } },
    });
    expect(egp.products.notInLines).toBe("0.0000");
    expect(usd).toMatchObject({
      currencyCode: "USD",
      current: { count: 1, total: "5.0000" },
      previous: { count: 1, total: "6.0000" },
    });
  });

  it("holds a tenant admin to their own stores", async () => {
    if (http.skip()) return;
    await get(SES_ADMIN_SPEC, { store_id: STORE_A_X }).expect(200);
    await get(SES_ADMIN_SPEC, { store_id: STORE_Q }).expect(404);
  });

  it("refuses a malformed query", async () => {
    if (http.skip()) return;
    await get(SES_OWNER_ALL, {}).expect(400);
    await get(SES_OWNER_ALL, { store_id: STORE_Q, period_days: "14" }).expect(400);
    await get(SES_OWNER_ALL, { store_id: STORE_Q, currency: "EGP" }).expect(400);
  });
});
