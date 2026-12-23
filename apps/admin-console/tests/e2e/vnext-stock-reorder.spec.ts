import { tFor } from "../../src/i18n/react";
import { stockCopyFor } from "../../src/next/stock/copy";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";
import { sideways, smallTargets } from "./vnext-write-checks";

/**
 * RT-1841 Stock › Reorder in the real shell (owner), against a mocked Backend-Core: one GET per
 * target (`target_cover_days` only when not the default), the proposal and received-only notice,
 * Unknown for the server's nulls, the flags in words, no write, no sideways scroll at 1440 and 390,
 * 44px targets at 390, axe in light. When `REORDER_SHOTS_DIR` is set the review screenshots are
 * written there (1440 and 390, light, at 2x).
 */
const SHOTS = process.env.REORDER_SHOTS_DIR;
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const ctx = {
  user: {
    id: "u1",
    email: "amal@northstar.eg",
    display_name: "Amal Saleh",
    is_platform_admin: false,
  },
  active_tenant: { id: "t1", name: "Northstar Retail" },
  active_store: null,
  active_role_code: "owner",
  memberships: [
    {
      tenant_id: "t1",
      tenant_name: "Northstar Retail",
      role_code: "owner",
      store_access_kind: "all",
    },
  ],
};
const base = {
  storeId: STORE,
  storeName: "Nasr City",
  storeStatus: "active",
  stockingUnit: "pcs",
  inboundInTransit: "0.0000",
  unitMismatchLines: 0,
  window: { from: "2026-09-25", to: "2026-10-22" },
  coveredDays: 28,
  shortHistory: false,
  askedButUnavailable: { events: 0, quantityRequested: 0 },
  velocityMayUnderstate: false,
};
const ROWS = [
  {
    ...base,
    productId: "0195a3c4-0000-7000-8000-00000000cc01",
    productName: "أرز مصري 1 كجم",
    sellableOnHand: "0.0000",
    unitsSold: "84.0000",
    velocityPerDay: "3.0000",
    coverState: "ok",
    daysOfCover: "0.0",
    askedButUnavailable: { events: 5, quantityRequested: 9 },
    velocityMayUnderstate: true,
    suggestedQuantity: "42.0000",
  },
  {
    ...base,
    productId: "0195a3c4-0000-7000-8000-00000000cc02",
    productName: "Olive oil 1L",
    sellableOnHand: "10.0000",
    inboundInTransit: "4.0000",
    unitsSold: "56.0000",
    velocityPerDay: "2.0000",
    coverState: "ok",
    daysOfCover: "5.0",
    suggestedQuantity: "14.0000",
  },
  {
    ...base,
    productId: "0195a3c4-0000-7000-8000-00000000cc03",
    productName: "Tea 100 bags",
    stockingUnit: null,
    sellableOnHand: null,
    unitsSold: "0.0000",
    velocityPerDay: "0.0000",
    coverState: "unknown",
    daysOfCover: null,
    coveredDays: 9,
    shortHistory: true,
    suggestedQuantity: null,
  },
];

/** RTV-54: a shop whose sales do not lower the recorded stock. */
const WHY = {
  storeId: STORE,
  storeName: "Nasr City",
  productId: ROWS[1].productId,
  productName: "Olive oil 1L",
  stockingUnit: "pcs",
  stock: {
    sellableOnHand: "10.0000",
    inboundInTransit: "4.0000",
    trust: "not_trusted",
    reason: "sales_not_lowering_stock",
    lastCountedAt: "2026-10-12T09:00:00Z",
    salesLowerStock: false,
  },
  cover: { state: "not_judged", daysOfCover: null },
  pace: {
    window: { from: "2026-09-25", to: "2026-10-22" },
    coveredDays: 28,
    unitsSold: "56.0000",
    velocityPerDay: "2.0000",
    unitMismatchLines: 0,
    recent: {
      from: "2026-10-16",
      to: "2026-10-22",
      days: 7,
      unitsSold: "28.0000",
      perDay: "4.0000",
    },
    earlier: {
      from: "2026-09-25",
      to: "2026-10-15",
      days: 21,
      unitsSold: "28.0000",
      perDay: "1.3333",
    },
  },
  movements: {
    since: "2026-09-25",
    kinds: [
      { kind: "transfer_out", quantity: "-6.0000", count: 1 },
      { kind: "removed_by_hand", quantity: "-2.0000", count: 1 },
    ],
    lastReceived: { at: "2026-09-10T09:00:00Z", kind: "supplier_receipt", quantity: "60.0000" },
  },
  askedButUnavailable: { events: 2, quantityRequested: 3 },
  causes: ["selling_faster"],
  asOf: "2026-10-23T08:30:00Z",
  completeness: "received_only",
  gaps: ["terminals_may_hold_unsent_sales"],
};
const TRUSTED = {
  ...WHY,
  stock: { ...WHY.stock, trust: "trusted", reason: null, salesLowerStock: true },
  cover: { state: "ok", daysOfCover: "5.0" },
  causes: ["selling_faster", "left_without_a_sale"],
};

async function mockReorder(page: Page, why: unknown = WHY) {
  const calls: { method: string; url: string }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/")) calls.push({ method: r.method(), url: r.url() });
  });
  await mockRealisticApi(page, ctx);
  await page.route(/\/api\/v1\/inventory\/reorder-suggestions(\?|$)/, (r) => {
    const u = new URL(r.request().url());
    return r.fulfill(
      json({
        rows: ROWS,
        nextCursor: null,
        asOf: "2026-10-23T08:30:00Z",
        targetCoverDays: Number(u.searchParams.get("target_cover_days") ?? 14),
        window: { from: "2026-09-25", to: "2026-10-22" },
        completeness: "received_only",
        gaps: ["terminals_may_hold_unsent_sales"],
      }),
    );
  });
  await page.route(/\/reorder-suggestions\/explanation\?/, (r) => r.fulfill(json(why)));
  return calls;
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-10-23T09:00:00Z"));
});

test.describe("VNext Stock › Reorder: owner", () => {
  test("one GET per target; notice, Unknown, flags in words; no write", async ({
    page,
    appLocale,
  }) => {
    const t = tFor(appLocale);
    const c = stockCopyFor(appLocale);
    const calls = await mockReorder(page);
    await page.goto("/next/stock/reorder");
    const table = page.getByRole("table", { name: t("reorder.table.caption") });
    await expect(table).toBeVisible();
    await expect(page.getByRole("link", { name: c.tReorder })).toBeVisible();
    await expect(page.getByText(t("reorder.notice.received"))).toBeVisible();
    await expect(table.getByText(t("reorder.cover.unknownNoRecord"))).toBeVisible();
    await expect(table.getByText(t("reorder.flag.understate"))).toBeVisible();
    await expect(table.getByText(t("reorder.flag.emptyShelf"))).toBeVisible();
    const reads = () => calls.filter((x) => x.url.includes("/inventory/reorder-suggestions"));
    expect(reads()).toHaveLength(1);
    expect(new URL(reads()[0].url).search).toBe("");
    await page.getByLabel(t("reorder.cover.label")).selectOption("28");
    await expect(page).toHaveURL(/cover=28/);
    await expect.poll(() => reads().length).toBe(2);
    expect(new URL(reads()[1].url).search).toBe("?target_cover_days=28");
    expect(calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"))).toEqual([]);
  });

  test("no sideways scroll at 1440 and 390; 44px targets at 390; axe in light", async ({
    page,
    appLocale,
  }) => {
    test.setTimeout(120_000);
    await mockReorder(page);
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/next/stock/reorder");
      await page.waitForLoadState("networkidle");
      expect(await sideways(page), `at ${w}px`).toBeLessThanOrEqual(0);
      if (w === 390) expect(await smallTargets(page), "targets at 390").toEqual([]);
      await expectNoAxeViolations(page, `reorder ${w} ${appLocale}`);
    }
  });
});

test.describe("VNext Stock › Reorder: why is it running out? (RTV-54)", () => {
  test.use({ deviceScaleFactor: SHOTS ? 2 : 1 });
  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    test(`opens by keyboard, says the stock is not trusted, closes back to the row, ${w}px`, async ({
      page,
      appLocale,
    }) => {
      test.setTimeout(120_000);
      const t = tFor(appLocale);
      const calls = await mockReorder(page);
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/next/stock/reorder");
      const open = page.getByRole("button", {
        name: t("reorder.why.openFor", { product: "Olive oil 1L", store: "Nasr City" }),
      });
      await open.focus();
      await page.keyboard.press("Enter");
      const panel = page.getByRole("dialog");
      await expect(panel).toContainText(t("reorder.why.reason.salesOff"));
      await expect(panel).toContainText(t("reorder.why.coverNotJudged"));
      expect(await sideways(page)).toBeLessThanOrEqual(0);
      if (w === 390) expect(await smallTargets(page), "targets at 390").toEqual([]);
      await expectNoAxeViolations(page, `reorder why ${w} ${appLocale}`);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/why-not-trusted-${w}-${appLocale}.png` });
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
      await expect(open).toBeFocused();
      expect(calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"))).toEqual([]);
    });
  }

  test("a trusted product shows its days of cover", async ({ page, appLocale }) => {
    const t = tFor(appLocale);
    await mockReorder(page, TRUSTED);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/next/stock/reorder?panel=why.${STORE}.${ROWS[1].productId}`);
    const panel = page.getByRole("dialog");
    await expect(panel).toContainText(t("reorder.why.trusted"));
    await expect(panel).not.toContainText(t("reorder.why.coverNotJudged"));
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/why-trusted-1440-${appLocale}.png` });
  });
});

test.describe("VNext Stock › Reorder: review screenshots", () => {
  test.use({ deviceScaleFactor: 2 });
  test("1440 and 390, light", async ({ page, appLocale }) => {
    test.skip(!SHOTS, "REORDER_SHOTS_DIR not set");
    test.setTimeout(120_000);
    await mockReorder(page);
    await page.addInitScript(() => {
      window.localStorage.setItem("rt.theme.v1:last", "light");
      window.localStorage.setItem("rt.theme.v1:user:u1", "light");
    });
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/next/stock/reorder");
      await page.waitForLoadState("networkidle");
      await page.screenshot({
        path: `${SHOTS}/reorder-${w}-light-${appLocale}.png`,
        fullPage: true,
      });
    }
  });
});
