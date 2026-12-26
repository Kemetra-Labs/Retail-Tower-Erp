import { salesCopyFor } from "../../src/next/sales/copy";
import { report } from "../unit/sales-by-store-fixtures";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1729: the VNext Sales workspace in the real shell (owner preview), against a mocked Backend-Core.
 * Four views, role gate, reads only, no sideways scroll at 1440/1024/390, axe in light and dark.
 * When `SALES_SHOTS_DIR` is set the journeys also write the review screenshots there.
 */
const SHOTS = process.env.SALES_SHOTS_DIR;
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const iso = (offset: number) => {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + offset))
    .toISOString()
    .slice(0, 10);
};
const ctx = (role: string, activeStore: { id: string; name: string } | null = null) => ({
  user: {
    id: "u1",
    email: "amal@northstar.eg",
    display_name: "Amal Saleh",
    is_platform_admin: false,
  },
  active_tenant: { id: "t1", name: "Northstar Retail" },
  active_store: activeStore,
  active_role_code: role,
  memberships: [
    { tenant_id: "t1", tenant_name: "Northstar Retail", role_code: role, store_access_kind: "all" },
  ],
});
const kpis = (count: number, total: string) => ({
  receivedSales: { count, byCurrency: [{ currencyCode: "EGP", count, total }] },
  voids: { count: 0, byCurrency: [] },
  returns: { count: 0, byCurrency: [] },
  legacyRefunds: { count: 0, byCurrency: [] },
  syncStatus: { captured: 0, synced: count, failedRetryable: 0, failedNeedsRepair: 0 },
  erpPosting: { posted: count - 1, pending: 1, failed: 0, unknown: 0 },
  shiftCloses: {
    count: 0,
    normal: 0,
    forced: 0,
    withVariance: 0,
    approvalMissing: { yes: 0, no: 0, unknown: 0 },
  },
});
function summary() {
  const days = Array.from({ length: 8 }, (_, i) => ({
    businessDate: iso(i - 7),
    kpis: kpis(40 + i, `${(8000 + i * 350).toFixed(4)}`),
  }));
  const rangeTotals = kpis(400, "90000.0000");
  return {
    scope: "all_in_scope",
    storeRef: null,
    from: iso(-7),
    to: iso(0),
    asOf: new Date().toISOString(),
    completeness: "received_only",
    stores: [
      {
        storeRef: STORE,
        storeTimezone: "Africa/Cairo",
        currentBusinessDate: iso(0),
        days,
        rangeTotals,
      },
    ],
    nextCursor: null,
    scopeTotals: { storeCount: 1, days, rangeTotals },
  };
}
const sale = {
  saleRef: "0190f000-0000-7000-8000-0000000007a1",
  storeRef: STORE,
  saleNumber: "R-0042",
  businessDate: iso(0),
  occurredAt: new Date().toISOString(),
  receivedAt: new Date().toISOString(),
  device: { deviceRef: null, label: "Till 1", labelSource: "snapshot" },
  operator: { userRef: null, displayName: "Mona Adel", nameSource: "snapshot" },
  currencyCode: "EGP",
  posTotal: "30.0000",
  syncStatus: "synced",
  voided: false,
  returnState: "none",
  erpPostingState: "posted",
};

const item = (name: string, unit: string, sold: string, value: string, ref: string | null) => ({
  productRef: ref,
  inCatalog: ref !== null,
  name,
  unit,
  currencyCode: "EGP",
  soldQuantity: sold,
  returnedQuantity: "1",
  netQuantity: String(Number(sold) - 1),
  netValue: value,
});
const byProduct = () => ({
  scope: "all_in_scope",
  storeRef: null,
  from: iso(-7),
  to: iso(0),
  asOf: new Date().toISOString(),
  completeness: "received_only",
  totals: [
    {
      currencyCode: "EGP",
      productsNetValue: "90000.0000",
      otherAdjustments: "0.0000",
      legacyRefunds: "0.0000",
      netSales: "90000.0000",
    },
  ],
  payments: [
    {
      currencyCode: "EGP",
      method: "cash",
      received: "70000.0000",
      givenBack: "500.0000",
      net: "69500.0000",
    },
    {
      currencyCode: "EGP",
      method: "card_external",
      received: "20500.0000",
      givenBack: "0.0000",
      net: "20500.0000",
    },
  ],
  items: [
    item("Full cream milk 1L", "piece", "1200", "54000.0000", STORE),
    item("Basmati rice", "kg", "310", "36000.0000", null),
  ],
  nextCursor: null,
});

async function mockSales(page: Page, role: string) {
  const calls: { method: string; url: string }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/")) calls.push({ method: r.method(), url: r.url() });
  });
  await mockRealisticApi(page, ctx(role));
  await page.route("**/api/v1/sales-summary**", (r) => r.fulfill(json(summary())));
  await page.route("**/api/v1/sales-by-store?**", (r) => r.fulfill(json(report())));
  await page.route("**/api/v1/sales?**", (r) =>
    r.fulfill(
      json({
        items: [sale],
        nextCursor: null,
        asOf: new Date().toISOString(),
        storeRef: STORE,
        storeTimezone: "Africa/Cairo",
        from: iso(0),
        to: iso(0),
      }),
    ),
  );
  await page.route("**/api/v1/sales-by-product?**", (r) => r.fulfill(json(byProduct())));
  return calls;
}

const shot = async (page: Page, name: string, locale: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${locale}.png`, fullPage: true });
};

test.describe("VNext Sales: owner", () => {
  test("By day, By store, By product and Receipts load on their own reads, GET only", async ({
    page,
    appLocale,
  }) => {
    const c = salesCopyFor(appLocale);
    const calls = await mockSales(page, "owner");
    await page.goto("/next/sales");
    await expect(page.getByRole("heading", { level: 1, name: c.title })).toBeVisible();
    await expect(page.locator(".d-sales-chart")).toBeVisible();
    await shot(page, "sales-day", appLocale);
    await page.getByRole("link", { name: c.tStores, exact: true }).click();
    await expect(page).toHaveURL(/\/next\/sales\/stores/);
    await expect(page.locator("table.d-table")).toBeVisible();
    await shot(page, "sales-stores", appLocale);
    await page.getByRole("link", { name: c.tProducts, exact: true }).click();
    await expect(page).toHaveURL(/\/next\/sales\/products/);
    await expect(page.getByText("Full cream milk 1L")).toBeVisible();
    await shot(page, "sales-products", appLocale);
    await page.getByRole("link", { name: c.tReceipts, exact: true }).click();
    await expect(page).toHaveURL(/\/next\/sales\/receipts/);
    await shot(page, "sales-receipts", appLocale);
    expect(calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"))).toEqual([]);
  });

  test("no sideways scroll at 1440, 1024 and 390", async ({ page }) => {
    await mockSales(page, "owner");
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const view of ["day", "stores", "products"]) {
        await page.goto(`/next/sales/${view}`);
        await page.waitForLoadState("networkidle");
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(over, `${view} at ${w}px`).toBeLessThanOrEqual(0);
      }
    }
  });

  test("at 390 a table that scrolls sideways is a named keyboard stop: axe finds nothing (RT-1802)", async ({
    page,
    appLocale,
  }) => {
    await mockSales(page, "owner");
    await page.setViewportSize({ width: 390, height: 844 });
    for (const view of ["day", "stores", "products"]) {
      await page.goto(`/next/sales/${view}`);
      await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
      await page.waitForLoadState("networkidle");
      const wrap = page.locator(".d-sales-tablewrap").first();
      if ((await wrap.getAttribute("data-scrolls")) !== null) {
        await expect(wrap).toHaveAttribute("role", "region");
        await expect(wrap).toHaveAttribute("tabindex", "0");
      }
      await expectNoAxeViolations(page, `sales ${view} 390 ${appLocale}`);
    }
  });

  test("axe finds nothing, light and dark", async ({ page, appLocale }) => {
    await mockSales(page, "owner");
    for (const theme of ["light", "dark"] as const) {
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const view of ["day", "stores", "products"]) {
        await page.goto(`/next/sales/${view}`);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `sales ${view} ${theme} ${appLocale}`);
      }
    }
  });
});

test("review screenshots: three views at 1440, 1024 and 390", async ({ page, appLocale }) => {
  test.skip(!SHOTS, "SALES_SHOTS_DIR not set");
  await mockSales(page, "owner");
  for (const [w, h] of [
    [1440, 900],
    [1024, 768],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const view of ["day", "stores", "receipts"]) {
      await page.goto(`/next/sales/${view}`);
      await page.waitForLoadState("networkidle");
      await page.screenshot({
        path: `${SHOTS}/matrix-${view}-${w}-${appLocale}.png`,
        fullPage: true,
      });
    }
  }
});

test.describe("VNext Sales: preview gate", () => {
  test("a cashier, a role VNext does not admit, never reaches the workspace (RT-1750)", async ({
    page,
    appLocale,
  }) => {
    const c = salesCopyFor(appLocale);
    await mockSales(page, "cashier");
    await page.goto("/next/sales");
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("heading", { level: 1, name: c.title })).toHaveCount(0);
  });
});
