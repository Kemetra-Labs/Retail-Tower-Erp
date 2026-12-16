import { tFor } from "../../src/i18n/react";
import { insightsCopyFor } from "../../src/next/insights/copy";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";
import { sideways, smallTargets } from "./vnext-write-checks";

/**
 * RT-1838 Insights › Cashier exceptions in the real shell (owner), against a mocked Backend-Core:
 * one GET with the URL's period, the reason-to-look notice and every gap, a resolved name and a
 * neutral "User …id", "Too few sales" for a cashier below the floor (never 0%), the drill-down to
 * that cashier's receipts, no write, no sideways scroll at 1440 and 390, 44px targets at 390, axe in
 * light. When `CASHIER_EXCEPTIONS_SHOTS_DIR` is set the review screenshots are written there (1440
 * and 390, light, at 2x).
 */
const SHOTS = process.env.CASHIER_EXCEPTIONS_SHOTS_DIR;
const MONA = "0195a3c4-0000-7000-8000-00000000e001";
const KARIM = "0195a3c4-0000-7000-8000-00000000e002";
const UNNAMED = "0195a3c4-0000-7000-8000-00000000e003";
const PATH = "/next/insights/cashier-exceptions";
const RANGE = "?from=2026-09-24&to=2026-10-23";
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
const ok = (n: number, d: number, rate: string) => ({
  numerator: n,
  denominator: d,
  rate,
  state: "ok",
});
const low = (n: number, d: number) => ({
  numerator: n,
  denominator: d,
  rate: null,
  state: "insufficient_sample",
});
const counts = {
  manualDiscountLines: 0,
  absVarianceByCurrency: [],
};
const OPERATORS = [
  {
    ...counts,
    storeRef: STORE,
    operatorUserRef: MONA,
    receivedSales: 412,
    voids: 9,
    returnsProcessed: 31,
    discountedSales: 14,
    managerApprovals: 6,
    forcedCloses: 1,
    shiftsClosed: 24,
    countedCloses: 24,
    closesWithVariance: 3,
    sampleState: "ok",
    rates: {
      voids: ok(9, 412, "0.0218"),
      returnsProcessed: ok(31, 412, "0.0752"),
      discountedSales: ok(14, 412, "0.0340"),
      managerApprovals: ok(6, 412, "0.0146"),
      forcedCloses: ok(1, 24, "0.0417"),
      closesWithVariance: ok(3, 24, "0.1250"),
    },
  },
  {
    ...counts,
    storeRef: STORE,
    operatorUserRef: KARIM,
    receivedSales: 287,
    voids: 3,
    returnsProcessed: 4,
    discountedSales: 22,
    managerApprovals: 0,
    forcedCloses: 0,
    shiftsClosed: 19,
    countedCloses: 19,
    closesWithVariance: 1,
    sampleState: "ok",
    rates: {
      voids: ok(3, 287, "0.0105"),
      returnsProcessed: ok(4, 287, "0.0139"),
      discountedSales: ok(22, 287, "0.0767"),
      managerApprovals: ok(0, 287, "0.0000"),
      forcedCloses: ok(0, 19, "0.0000"),
      closesWithVariance: ok(1, 19, "0.0526"),
    },
  },
  {
    ...counts,
    storeRef: STORE,
    operatorUserRef: UNNAMED,
    receivedSales: 18,
    voids: 2,
    returnsProcessed: 0,
    discountedSales: 1,
    managerApprovals: 0,
    forcedCloses: 0,
    shiftsClosed: 0,
    countedCloses: 0,
    closesWithVariance: 0,
    sampleState: "insufficient_sample",
    rates: {
      voids: low(2, 18),
      returnsProcessed: low(0, 18),
      discountedSales: low(1, 18),
      managerApprovals: low(0, 18),
      forcedCloses: low(0, 0),
      closesWithVariance: low(0, 0),
    },
  },
];
const median = (m: string | null) => ({ median: m, eligibleOperators: m ? 2 : 0 });

async function mockExceptions(page: Page) {
  const calls: { method: string; url: string }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/")) calls.push({ method: r.method(), url: r.url() });
  });
  await mockRealisticApi(page, ctx);
  await page.route("**/api/v1/console/people**", (r) =>
    r.fulfill(
      json({
        items: [
          { user_id: MONA, display_name: "منى عادل" },
          { user_id: KARIM, display_name: "Karim Hassan" },
        ],
      }),
    ),
  );
  await page.route(/\/api\/v1\/cashier-exceptions\/summary(\?|$)/, (r) => {
    const u = new URL(r.request().url());
    return r.fulfill(
      json({
        scope: "all_in_scope",
        storeRef: null,
        from: u.searchParams.get("from"),
        to: u.searchParams.get("to"),
        asOf: "2026-10-23T08:30:00Z",
        completeness: "received_only",
        sampleFloor: 30,
        gaps: [
          "unsynced_till_facts",
          "manual_discounts_provenance",
          "manager_approvals_provenance",
        ],
        stores: [
          {
            storeRef: STORE,
            storeTimezone: "Africa/Cairo",
            operatorCount: 3,
            eligibleOperators: 2,
            medians: {
              voids: median("0.0162"),
              returnsProcessed: median("0.0446"),
              discountedSales: median("0.0554"),
              managerApprovals: median("0.0073"),
              forcedCloses: median("0.0209"),
              closesWithVariance: median("0.0888"),
            },
          },
        ],
        operators: OPERATORS,
        nextCursor: null,
      }),
    );
  });
  return calls;
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-10-23T09:00:00Z"));
});

test.describe("VNext Insights › Cashier exceptions: owner", () => {
  test("one GET with the period; notice, gaps, names, too few sales, drill-down; no write", async ({
    page,
    appLocale,
  }) => {
    const t = tFor(appLocale);
    const c = insightsCopyFor(appLocale);
    const calls = await mockExceptions(page);
    await page.goto(`${PATH}${RANGE}`);
    const table = page.getByRole("table", { name: t("cashierExceptions.table.caption") });
    await expect(table).toBeVisible();
    await expect(page.getByRole("link", { name: c.tCashierExceptions })).toBeVisible();
    await expect(page.getByText(t("cashierExceptions.notice.look"))).toBeVisible();
    for (const key of [
      "cashierExceptions.gap.unsynced",
      "cashierExceptions.gap.discounts",
      "cashierExceptions.gap.approvals",
    ] as const) {
      await expect(page.getByText(t(key))).toBeVisible();
    }
    await expect(table.getByText("Karim Hassan")).toBeVisible();
    await expect(table.getByText(t("cashierExceptions.cell.tooFew"))).toHaveCount(6);
    const reads = () => calls.filter((x) => x.url.includes("/cashier-exceptions/summary"));
    expect(reads()).toHaveLength(1);
    expect(new URL(reads()[0].url).search).toBe("?from=2026-09-24&to=2026-10-23");
    const drill = table.getByRole("link", { name: t("cashierExceptions.person.drill") }).first();
    await expect(drill).toHaveAttribute(
      "href",
      `/next/sales/receipts?store=${STORE}&date=2026-10-23&operator=${MONA}`,
    );
    expect(calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"))).toEqual([]);
  });

  test("no sideways scroll at 1440 and 390; 44px targets at 390; axe in light", async ({
    page,
    appLocale,
  }) => {
    test.setTimeout(120_000);
    await mockExceptions(page);
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`${PATH}${RANGE}`);
      await page.waitForLoadState("networkidle");
      expect(await sideways(page), `at ${w}px`).toBeLessThanOrEqual(0);
      if (w === 390) expect(await smallTargets(page), "targets at 390").toEqual([]);
      await expectNoAxeViolations(page, `cashier exceptions ${w} ${appLocale}`);
    }
  });
});

test.describe("VNext Insights › Cashier exceptions: review screenshots", () => {
  test.use({ deviceScaleFactor: 2 });
  test("1440 and 390, light", async ({ page, appLocale }) => {
    test.skip(!SHOTS, "CASHIER_EXCEPTIONS_SHOTS_DIR not set");
    test.setTimeout(120_000);
    await mockExceptions(page);
    await page.addInitScript(() => {
      window.localStorage.setItem("rt.theme.v1:last", "light");
      window.localStorage.setItem("rt.theme.v1:user:u1", "light");
    });
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`${PATH}${RANGE}`);
      await page.waitForLoadState("networkidle");
      await page.screenshot({
        path: `${SHOTS}/cashier-exceptions-${w}-light-${appLocale}.png`,
        fullPage: true,
      });
    }
  });
});
