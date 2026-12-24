import { tFor } from "../../src/i18n/react";
import { stockCopyFor } from "../../src/next/stock/copy";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";
import { mockStockWhy } from "./stock-why-data";
import { smallTargets } from "./vnext-write-checks";

/**
 * RT-1733: the VNext Stock workspace in the real shell (owner preview), against a mocked Backend-Core.
 * Three views, role gate, reads only (plus the one existing snapshot request), no sideways scroll at
 * 1440/1024/390, axe in light and dark. When `STOCK_SHOTS_DIR` is set the journeys also write the
 * review screenshots there.
 */
const SHOTS = process.env.STOCK_SHOTS_DIR;
const DEVICE = "0f8fad5b-d9cb-469f-a165-70867728950e";
const LOC = "0190f000-0000-7000-8000-0000000000c1";
const PRODUCT = "0190f000-0000-7000-8000-0000000000a1";
const LOAD_OLDER: Record<string, string> = {
  en: "Load older movements",
  ar: "تحميل حركات أقدم",
};
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const ctx = (role: string) => ({
  user: {
    id: "u1",
    email: "amal@northstar.eg",
    display_name: "Amal Saleh",
    is_platform_admin: false,
  },
  active_tenant: { id: "t1", name: "Northstar Retail" },
  active_store: null,
  active_role_code: role,
  memberships: [
    { tenant_id: "t1", tenant_name: "Northstar Retail", role_code: role, store_access_kind: "all" },
  ],
});
const lowStock = {
  asOf: new Date().toISOString(),
  completeness: "received_only",
  storeId: null,
  limit: 50,
  evaluatedCount: 12,
  belowReorderCount: 2,
  salesLowerStock: false,
  criticalCount: 1,
  unknownOnHandCount: 1,
  negativeOnHandCount: 0,
  truncated: false,
  items: [
    {
      storeId: STORE,
      storeName: "Nasr City",
      storeStatus: "active",
      productId: "0190f000-0000-7000-8000-0000000000a1",
      productName: "Olive oil 1L",
      stockingUnit: "bottle",
      sellableOnHand: "2.0000",
      reorderLevel: "10.0000",
      criticalLevel: "3.0000",
      thresholdSource: "store",
      band: "critical",
      levelRatio: "0.2000",
      trust: {
        state: "trusted",
        reason: null,
        salesLowerStock: true,
        lastCountedAt: "2026-12-01T08:00:00Z",
      },
    },
    {
      storeId: STORE,
      storeName: "Nasr City",
      storeStatus: "active",
      productId: "0190f000-0000-7000-8000-0000000000a2",
      productName: "Basmati rice 5kg",
      stockingUnit: "bag",
      sellableOnHand: "6.0000",
      reorderLevel: "8.0000",
      criticalLevel: null,
      thresholdSource: "tenant",
      band: "low",
      levelRatio: "0.7500",
      trust: {
        state: "not_trusted",
        reason: "never_counted",
        salesLowerStock: false,
        lastCountedAt: null,
      },
    },
  ],
};
const snapshot = (over: Record<string, unknown> = {}) => ({
  status: "fresh",
  readAt: new Date().toISOString(),
  recordedAt: new Date().toISOString(),
  runId: "run-1",
  erpnextWarehouseRef: "Nasr City - NS",
  reportedEntryCount: 120,
  staleAfterSeconds: 86400,
  pendingRequest: null,
  ...over,
});
const setting = {
  enabled: false,
  changedAt: null,
  changedBy: null,
  readinessMet: false,
  unmetReadiness: [
    {
      code: "store_barrier_unprovable",
      storeId: STORE,
      message: "x",
      subject: { deviceId: DEVICE },
    },
    { code: "connector_not_seen", storeId: null, message: "x" },
  ],
};

async function mockStock(page: Page, role: string) {
  const calls: { method: string; url: string }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/")) calls.push({ method: r.method(), url: r.url() });
  });
  await mockRealisticApi(page, ctx(role));
  await page.route("**/api/v1/inventory/low-stock**", (r) => r.fulfill(json(lowStock)));
  await page.route("**/api/inventory/v1/settings/count-sessions", (r) => r.fulfill(json(setting)));
  await page.route("**/erpnext-reconciliation/negative-on-hand/stores**", (r) =>
    r.fulfill(
      json({
        items: [
          { storeId: STORE, storeName: "Nasr City", snapshot: snapshot(), negativeItemCount: 1 },
        ],
        nextCursor: null,
      }),
    ),
  );
  await page.route(`**/erpnext-reconciliation/stores/${STORE}/negative-on-hand**`, (r) =>
    r.fulfill(
      json({
        storeId: STORE,
        snapshot: snapshot(),
        items: [
          {
            discrepancyKind: "erpnext_negative_on_hand",
            erpnextItemRef: { name: "ITEM-1" },
            mappingStatus: "mapped",
            tenantProduct: { id: "p1", name: "Olive oil 1L" },
            erpnextWarehouseRef: "Nasr City - NS",
            quantity: "-3.000",
            stockUom: "Nos",
          },
        ],
        nextCursor: null,
      }),
    ),
  );
  // RT-1806 S-B1: the On hand view's reads.
  await page.route(`**/api/inventory/v1/stores/${STORE}/locations**`, (r) =>
    r.fulfill(
      json({
        items: [
          {
            id: LOC,
            storeId: STORE,
            name: "Front shelf",
            code: "FRONT",
            kind: "primary",
            isActive: true,
          },
        ],
      }),
    ),
  );
  await page.route(`**/api/inventory/v1/stores/${STORE}/movements**`, (r) => {
    const cursor = new URL(r.request().url()).searchParams.get("cursor");
    const m = (id: string, qty: string) => ({
      id,
      storeId: STORE,
      movementType: "inbound",
      tenantProductRef: id === "m1" ? PRODUCT : null,
      quantity: qty,
      stockingUnit: "bottle",
      stockLocationId: LOC,
      inventoryStatus: "sellable",
      reason: "Supplier delivery",
      integrationState: "confirmed",
      occurredAt: new Date().toISOString(),
    });
    return r.fulfill(
      json(
        cursor
          ? { items: [m("m2", "7.0000")], nextCursor: null }
          : { items: [m("m1", "12.5000")], nextCursor: "c2" },
      ),
    );
  });
  // RT-1806 S-B2: one product's on-hand and its tracking identities.
  await page.route(`**/api/inventory/v1/on-hand/${STORE}/${PRODUCT}`, (r) =>
    r.fulfill(
      json({
        storeId: STORE,
        productId: PRODUCT,
        quantity: "15.0000",
        stockingUnit: "bottle",
        negativeBalance: false,
        sellableQuantity: "12.0000",
        statusQuantities: [
          { inventoryStatus: "sellable", quantity: "12.0000" },
          { inventoryStatus: "damaged", quantity: "3.0000" },
        ],
        availability: {
          asOf: new Date().toISOString(),
          primaryLocationId: LOC,
          primarySellable: "12.0000",
          expiredTrackedSellable: "0.0000",
          activeReserved: "2.0000",
          safetyProtection: "1.0000",
          availableToSell: "9.0000",
          inTransitInbound: "4.0000",
          inTransitOutbound: "0.0000",
          onOrder: null,
        },
      }),
    ),
  );
  await page.route(`**/api/inventory/v1/products/${PRODUCT}/tracking-identities**`, (r) =>
    r.fulfill(
      json({
        items: [
          {
            id: "tr1",
            kind: "batch",
            code: "LOT-7",
            expiryDate: "2027-03-01",
            manufacturedOn: null,
          },
        ],
        nextCursor: null,
      }),
    ),
  );
  return calls;
}

const shot = async (page: Page, name: string, locale: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${locale}.png`, fullPage: true });
};

test.describe("VNext Stock: owner", () => {
  test("Low stock, Differences and Counts load on their own reads, GET only", async ({
    page,
    appLocale,
  }) => {
    const c = stockCopyFor(appLocale);
    const calls = await mockStock(page, "owner");
    await page.goto("/next/stock");
    await expect(page.getByRole("heading", { level: 1, name: c.title })).toBeVisible();
    await expect(page.getByText("Olive oil 1L")).toBeVisible();
    await shot(page, "stock-low", appLocale);
    await page.getByRole("link", { name: c.tDiff, exact: true }).click();
    await expect(page).toHaveURL(/\/next\/stock\/diff$/);
    await expect(page.locator("table.d-table")).toBeVisible();
    await shot(page, "stock-diff", appLocale);
    await page.getByRole("link", { name: new RegExp(c.openStore) }).click();
    await expect(page).toHaveURL(new RegExp(`/next/stock/diff/${STORE}`));
    await expect(page.getByText("-3", { exact: true })).toBeVisible();
    await shot(page, "stock-diff-store", appLocale);
    await page.goto("/next/stock/counts");
    await expect(page.getByText(c.stopsTitle(2))).toBeVisible();
    await expect(page.getByRole("link", { name: c.resolveDevice })).toHaveAttribute(
      "href",
      `/next/network/devices/${DEVICE}`,
    );
    await shot(page, "stock-counts", appLocale);
    expect(calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"))).toEqual([]);
  });

  test("On hand: a store's locations and ledger, Load more at 390, GET only (RT-1806 S-B1)", async ({
    page,
    appLocale,
  }) => {
    const c = stockCopyFor(appLocale);
    const calls = await mockStock(page, "owner");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/next/stock");
    await page.getByRole("link", { name: c.tOnHand, exact: true }).click();
    await expect(page).toHaveURL(/\/next\/stock\/onhand$/);
    await page
      .getByRole("link", { name: new RegExp(c.openStoreStock) })
      .first()
      .click();
    await expect(page).toHaveURL(new RegExp(`/next/stock/onhand/${STORE}$`));
    await expect(page.locator("th bdi", { hasText: "Front shelf" })).toBeVisible();
    const qty = page.getByTestId("onhand-qty");
    await expect(qty).toHaveCount(1);
    await expect(qty.first()).toContainText("12.5");
    // The product cell links to its on-hand page (S-B2).
    await expect(page.locator(`a[href="/next/stock/onhand/${STORE}/${PRODUCT}"]`)).toBeVisible();
    await page.getByRole("button", { name: LOAD_OLDER[appLocale] }).click();
    await expect(qty).toHaveCount(2);
    await expect(qty.nth(1)).toContainText("7");
    await shot(page, "stock-onhand-store", appLocale);
    await page.locator(`a[href="/next/stock/onhand/${STORE}/${PRODUCT}"]`).click();
    await expect(page.getByTestId("onhand-ats")).toContainText("9");
    await expect(page.getByTestId("onhand-fact-physical")).toContainText("15");
    await shot(page, "stock-onhand-product", appLocale);
    expect(calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"))).toEqual([]);
  });

  test("Low stock at 390 says which figure is not reliable, and why (RTV-61)", async ({
    page,
    appLocale,
  }) => {
    const t = tFor(appLocale);
    await mockStock(page, "owner");
    await mockStockWhy(page, lowStock.items[1]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/next/stock/low");
    await expect(page.getByText(t("stockWhy.salesOff"))).toBeVisible();
    await expect(page.locator("tr", { hasText: "Basmati rice 5kg" })).toContainText(
      t("stockWhy.notReliable"),
    );
    await expect(page.locator("tr", { hasText: "Basmati rice 5kg" })).toContainText(
      t("stockWhy.reason.neverCounted"),
    );
    await expect(page.locator("tr", { hasText: "Olive oil 1L" })).not.toContainText(
      t("stockWhy.notReliable"),
    );
    expect(await smallTargets(page), "targets at 390").toEqual([]);
    await shot(page, "stock-low-390", appLocale);
    const why = page.getByRole("button", { name: /Basmati rice 5kg/ });
    await why.focus();
    await page.keyboard.press("Enter");
    const panel = page.getByRole("dialog", { name: t("stockWhy.title") });
    await expect(panel).toContainText(t("stockWhy.reason.neverCounted"));
    await expectNoAxeViolations(page, `stock low why ${appLocale}`);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(why).toBeFocused();
  });

  test("no sideways scroll at 1440, 1024 and 390", async ({ page }) => {
    await mockStock(page, "owner");
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const view of [
        "low",
        "diff",
        `diff/${STORE}`,
        "counts",
        `onhand/${STORE}`,
        `onhand/${STORE}/${PRODUCT}`,
      ]) {
        await page.goto(`/next/stock/${view}`);
        await page.waitForLoadState("networkidle");
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(over, `${view} at ${w}px`).toBeLessThanOrEqual(0);
      }
    }
  });

  // One test per theme, so each page carries one theme initializer; the theme is asserted before axe.
  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing, ${theme}`, async ({ page, appLocale }) => {
      await mockStock(page, "owner");
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const view of [
        "low",
        "diff",
        "counts",
        `onhand/${STORE}`,
        `onhand/${STORE}/${PRODUCT}`,
      ]) {
        await page.goto(`/next/stock/${view}`);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        if (theme === "dark") {
          await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
        } else {
          await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");
        }
        await expectNoAxeViolations(page, `stock ${view} ${theme} ${appLocale}`);
      }
    });
  }
});

test("review screenshots: views at 1440, 1024 and 390", async ({ page, appLocale }) => {
  test.skip(!SHOTS, "STOCK_SHOTS_DIR not set");
  await mockStock(page, "owner");
  for (const [w, h] of [
    [1440, 900],
    [1024, 768],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const view of [
      "low",
      "diff",
      `diff/${STORE}`,
      "counts",
      `onhand/${STORE}`,
      `onhand/${STORE}/${PRODUCT}`,
    ]) {
      await page.goto(`/next/stock/${view}`);
      await page.waitForLoadState("networkidle");
      await page.screenshot({
        path: `${SHOTS}/matrix-${view.replace("/", "-")}-${w}-${appLocale}.png`,
        fullPage: true,
      });
    }
  }
});

test.describe("VNext Stock: preview gate", () => {
  test("a cashier, a role VNext does not admit, never reaches the workspace (RT-1750)", async ({
    page,
    appLocale,
  }) => {
    const c = stockCopyFor(appLocale);
    await mockStock(page, "cashier");
    await page.goto("/next/stock");
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("heading", { level: 1, name: c.title })).toHaveCount(0);
  });
});

/**
 * RT-1810 Residue R1 (UX/UI council 2026-12-13): the Low stock figures follow what the read can
 * say. Not configured shows no figure, nothing judgeable shows the judgements as unknown, never 0;
 * on a desktop and on a phone. `TRUTH_SHOTS_DIR` writes the review captures.
 */
test.describe("VNext Stock: Low stock figures only when known (RT-1810 R1)", () => {
  const TRUTH_SHOTS = process.env.TRUTH_SHOTS_DIR;
  const empty = { items: [], truncated: false, belowReorderCount: 0, criticalCount: 0 };
  const cases = [
    [
      "unconfigured",
      { ...empty, evaluatedCount: 0, unknownOnHandCount: 0, negativeOnHandCount: 0 },
    ],
    ["unchecked", { ...empty, evaluatedCount: 5, unknownOnHandCount: 3, negativeOnHandCount: 2 }],
  ] as const;
  for (const [name, body] of cases) {
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      test(`${name} at ${w}px`, async ({ page, appLocale }) => {
        const c = stockCopyFor(appLocale);
        await mockStock(page, "owner");
        await page.route("**/api/v1/inventory/low-stock**", (r) =>
          r.fulfill(json({ ...lowStock, ...body })),
        );
        await page.setViewportSize({ width: w, height: h });
        await page.goto("/next/stock/low");
        const band = page.locator("section.d-stock-sum");
        if (name === "unconfigured") {
          await expect(page.getByText(c.lowUnconfiguredTitle)).toBeVisible();
          await expect(band).toHaveCount(0);
        } else {
          await expect(page.getByText(c.lowUncheckedTitle)).toBeVisible();
          const lead = band.locator(".d-stock-lead");
          await expect(lead.getByText(c.critical)).toBeVisible();
          await expect(lead.getByText(c.unknown)).toHaveCount(2);
          await expect(lead).not.toContainText("0");
        }
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(over).toBeLessThanOrEqual(0);
        if (TRUTH_SHOTS) {
          await page.screenshot({
            path: `${TRUTH_SHOTS}/stock-low-${name}-${w}-${appLocale}.png`,
            fullPage: true,
          });
        }
      });
    }
  }
});
