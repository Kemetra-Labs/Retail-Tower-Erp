import { stockCopyFor } from "../../src/next/stock/copy";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1733: the VNext Stock workspace in the real shell (owner preview), against a mocked Backend-Core.
 * Three views, role gate, reads only (plus the one existing snapshot request), no sideways scroll at
 * 1440/1024/390, axe in light and dark. When `STOCK_SHOTS_DIR` is set the journeys also write the
 * review screenshots there.
 */
const SHOTS = process.env.STOCK_SHOTS_DIR;
const DEVICE = "0f8fad5b-d9cb-469f-a165-70867728950e";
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

  test("no sideways scroll at 1440, 1024 and 390", async ({ page }) => {
    await mockStock(page, "owner");
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const view of ["low", "diff", `diff/${STORE}`, "counts"]) {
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
      for (const view of ["low", "diff", "counts"]) {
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
    for (const view of ["low", "diff", `diff/${STORE}`, "counts"]) {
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
