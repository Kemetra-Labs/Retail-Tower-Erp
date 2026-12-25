import { tFor } from "../../src/i18n/react";
import { insightsCopyFor } from "../../src/next/insights/copy";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";
import { sideways, smallTargets } from "./vnext-write-checks";

/**
 * RTV-144 Insights › Cash differences in the real shell (owner), against a mocked Backend-Core: one
 * GET with the URL's period, the caution, short and over apart, the served limit, the gaps, a zero
 * difference with no all-clear, the shift-list link, no write, no sideways scroll at 1440 and 390,
 * 44px targets at 390, axe in light. When `CASH_DIFFERENCES_SHOTS_DIR` is set the review screenshots
 * are written there (1440, light, at 2x).
 */
const SHOTS = process.env.CASH_DIFFERENCES_SHOTS_DIR;
const STORE_2 = "0195a3c4-0000-7000-8000-0000000c5002";
const PATH = "/next/insights/cash-differences";
const RANGE = "?from=2026-10-16&to=2026-10-22";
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
const egp = {
  currencyCode: "EGP",
  shortTotal: "310.0000",
  overTotal: "45.0000",
  shortCloses: 4,
  overCloses: 2,
  countedCloses: 14,
  countedForcedCloses: 1,
  closesWithDifference: 6,
  closesAtOrOverLimit: 3,
};
const STORES = [
  {
    storeRef: STORE,
    storeName: "Nasr City",
    currencies: [egp],
    repeatedShortage: {
      windowFrom: "2026-10-17",
      windowTo: "2026-10-23",
      shortCloses: 4,
      shortTotal: "260.0000",
    },
    uncountedForcedCloses: 1,
    openShifts: 2,
    silentTills: 0,
  },
  {
    storeRef: STORE_2,
    storeName: "Alexandria Corniche",
    currencies: [
      {
        ...egp,
        shortTotal: "0.0000",
        overTotal: "0.0000",
        shortCloses: 0,
        overCloses: 0,
        countedForcedCloses: 0,
        closesWithDifference: 0,
        closesAtOrOverLimit: 0,
      },
    ],
    repeatedShortage: null,
    uncountedForcedCloses: 0,
    openShifts: 0,
    silentTills: 1,
  },
];

async function mockDifferences(page: Page) {
  const calls: { method: string; url: string }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/")) calls.push({ method: r.method(), url: r.url() });
  });
  await mockRealisticApi(page, ctx);
  await page.route(/\/api\/v1\/cash-differences(\?|$)/, (r) => {
    const u = new URL(r.request().url());
    return r.fulfill(
      json({
        from: u.searchParams.get("from"),
        to: u.searchParams.get("to"),
        asOf: "2026-10-23T08:30:00Z",
        completeness: "received_only",
        limits: {
          currencyCode: "EGP",
          perShift: "50.0000",
          repeated: { minShortCloses: 3, minShortTotal: "200.0000", days: 7 },
        },
        stores: STORES,
      }),
    );
  });
  return calls;
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-10-23T09:00:00Z"));
});

test.describe("VNext Insights › Cash differences: owner", () => {
  test("one GET; caution, figures, gaps, no all-clear, shift-list link; no write", async ({
    page,
    appLocale,
  }) => {
    const t = tFor(appLocale);
    const c = insightsCopyFor(appLocale);
    const calls = await mockDifferences(page);
    await page.goto(`${PATH}${RANGE}`);
    await expect(page.getByRole("heading", { level: 2, name: "Nasr City" })).toBeVisible();
    await expect(page.getByRole("link", { name: c.tCashDifferences })).toBeVisible();
    await expect(page.getByText(t("cashDifferences.caution.lead"))).toBeVisible();
    await expect(page.getByText("310.00")).toBeVisible();
    await expect(page.getByText("45.00")).toBeVisible();
    await expect(page.getByText(t("cashDifferences.gaps.title"))).toHaveCount(2);
    await expect(page.getByText(t("cashDifferences.empty.noDifference"))).toHaveCount(1);
    const reads = () => calls.filter((x) => x.url.includes("/api/v1/cash-differences"));
    expect(reads()).toHaveLength(1);
    expect(new URL(reads()[0].url).search).toBe(RANGE);
    const drill = page.getByRole("link", {
      name: t("cashDifferences.drill.allFor", { name: "Nasr City" }),
    });
    await expect(drill).toHaveAttribute(
      "href",
      `/shift-closes?store=${STORE}&from=2026-10-16&to=2026-10-22&min=0.001`,
    );
    expect(calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"))).toEqual([]);
  });

  test("no sideways scroll at 1440 and 390; 44px targets at 390; axe in light", async ({
    page,
    appLocale,
  }) => {
    test.setTimeout(120_000);
    await mockDifferences(page);
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`${PATH}${RANGE}`);
      await page.waitForLoadState("networkidle");
      expect(await sideways(page), `at ${w}px`).toBeLessThanOrEqual(0);
      if (w === 390) expect(await smallTargets(page), "targets at 390").toEqual([]);
      await expectNoAxeViolations(page, `cash differences ${w} ${appLocale}`);
    }
  });
});

test.describe("VNext Insights › Cash differences: review screenshots", () => {
  test.use({ deviceScaleFactor: 2 });
  test("1440, light", async ({ page, appLocale }) => {
    test.skip(!SHOTS, "CASH_DIFFERENCES_SHOTS_DIR not set");
    test.setTimeout(120_000);
    await mockDifferences(page);
    await page.addInitScript(() => {
      window.localStorage.setItem("rt.theme.v1:last", "light");
      window.localStorage.setItem("rt.theme.v1:user:u1", "light");
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${PATH}${RANGE}`);
    await page.waitForLoadState("networkidle");
    await page.screenshot({
      path: `${SHOTS}/cash-differences-1440-light-${appLocale}.png`,
      fullPage: true,
    });
  });
});
