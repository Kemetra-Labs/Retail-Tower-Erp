import { insightsCopyFor } from "../../src/next/insights/copy";
import { report as storesReport } from "../unit/sales-by-store-fixtures";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";
import { sideways, smallTargets } from "./vnext-write-checks";

/**
 * RT-1781 (RT-1748 I1): the VNext Insights workspace in the real shell (owner preview), against a
 * mocked Backend-Core: the home, Sales by day (period, CSV, Back), the table before the chart in tab
 * order, no sideways scroll and 44px targets, axe in light and dark. When `INSIGHTS_SHOTS_DIR` is set
 * the review screenshots (AC2, D9) are written there.
 */
const SHOTS = process.env.INSIGHTS_SHOTS_DIR;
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
const money = (count: number, lines: [string, string][]) => ({
  count,
  byCurrency: lines.map(([currencyCode, total]) => ({ currencyCode, count, total })),
});
const kpis = (count: number, total: string, usd?: string) => ({
  receivedSales: money(
    count,
    usd
      ? [
          ["EGP", total],
          ["USD", usd],
        ]
      : [["EGP", total]],
  ),
  voids: money(1, [["EGP", "25.0000"]]),
  returns: money(0, []),
  legacyRefunds: money(0, []),
  syncStatus: { captured: 1, synced: count, failedRetryable: 0, failedNeedsRepair: 0 },
  erpPosting: { posted: count - 2, pending: 1, failed: 0, unknown: 1 },
  shiftCloses: {
    count: 2,
    normal: 2,
    forced: 0,
    withVariance: 1,
    approvalMissing: { yes: 0, no: 1, unknown: 0 },
  },
});

/** A served week: one day missing from the read (unknown), today still running, two currencies. */
function summary(from: string, to: string) {
  const days: { businessDate: string; kpis: ReturnType<typeof kpis> }[] = [];
  for (let d = from, i = 0; d <= to; i += 1) {
    if (d !== iso(-3)) {
      days.push({
        businessDate: d,
        kpis: kpis(40 + i, `${8000 + i * 350}.0000`, i === 2 ? "120.0000" : undefined),
      });
    }
    d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  }
  const rangeTotals = kpis(400, "90000.0000", "120.0000");
  return {
    scope: "all_in_scope",
    storeRef: null,
    from,
    to,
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

async function mockInsights(page: Page, role = "owner", status = 200) {
  const calls: { method: string; url: string }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/")) calls.push({ method: r.method(), url: r.url() });
  });
  await mockRealisticApi(page, ctx(role));
  await page.route(/\/api\/v1\/sales-summary(\?|$)/, (r) => {
    const u = new URL(r.request().url());
    if (status !== 200) {
      return r.fulfill(
        json(
          { error: { code: "internal_error", message: "x", request_id: "req-e2e-5001" } },
          status,
        ),
      );
    }
    return r.fulfill(
      json(summary(u.searchParams.get("from") ?? iso(-7), u.searchParams.get("to") ?? iso(0))),
    );
  });
  await page.route(/\/api\/v1\/sales-by-store(\?|$)/, (r) => {
    const u = new URL(r.request().url());
    const compare = u.searchParams.get("compare") === "none" ? "none" : "previous_period";
    const currency = u.searchParams.get("currency") ?? "EGP";
    return r.fulfill(json(storesReport({ compare, currency })));
  });
  return calls;
}

const PATHS = [
  "/next/insights",
  "/next/insights/daily",
  "/next/insights/stores",
  "/next/insights/posting",
];
const WIDTHS = [
  [1440, 900],
  [1280, 800],
  [1024, 768],
  [768, 1024],
  [390, 844],
] as const;

test.describe("VNext Insights: owner", () => {
  test("home → By day, a period, the CSV and Back; GET only", async ({ page, appLocale }) => {
    const c = insightsCopyFor(appLocale);
    const calls = await mockInsights(page);
    await page.goto("/next/insights");
    await expect(page.getByRole("heading", { level: 1, name: c.title })).toBeVisible();
    await expect(page.locator(".d-ins-card")).toHaveCount(10);
    await page.locator('[data-card="daily"] a').click();
    await expect(page).toHaveURL(/\/next\/insights\/daily$/);
    await expect(page.getByRole("table", { name: c.moneyTitle })).toBeVisible();
    await page.getByRole("button", { name: c.last10 }).click();
    await expect(page).toHaveURL(new RegExp(`from=${iso(-9)}&to=${iso(0)}`));
    await expect(page.getByRole("table", { name: c.moneyTitle }).locator("tbody tr")).toHaveCount(
      10,
    );
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: c.export }).click();
    expect((await download).suggestedFilename()).toBe(`sales-daily_${iso(-9)}_${iso(0)}.csv`);
    await page.goBack();
    await expect(page).toHaveURL(/\/next\/insights\/daily$/);
    await expect(page.getByRole("table", { name: c.moneyTitle }).locator("tbody tr")).toHaveCount(
      8,
    );
    expect(calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"))).toEqual([]);
  });

  test("the money table comes before the chart's currency in the document (focus) order", async ({
    page,
    appLocale,
  }) => {
    const c = insightsCopyFor(appLocale);
    await mockInsights(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/next/insights/daily");
    await expect(page.getByRole("table", { name: c.moneyTitle })).toBeVisible();
    // Two-currency week: the chart has its currency control, and it follows the table in focus order.
    const follows = await page.evaluate(() => {
      const table = document.querySelector("table.d-ins-table");
      const pick = document.querySelector(".d-ins-cur select");
      return Boolean(
        table && pick && table.compareDocumentPosition(pick) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
    });
    expect(follows).toBe(true);
    await expect(
      page.locator(".d-ins-chart a, .d-ins-chart button, .d-ins-chart [tabindex]"),
    ).toHaveCount(0);
  });

  test("By store: a preset, currency and compare write the URL; reload and Back restore them, one read each", async ({
    page,
    appLocale,
  }) => {
    const c = insightsCopyFor(appLocale);
    const calls = await mockInsights(page);
    const reads = () => calls.filter((x) => x.url.includes("/sales-by-store")).length;
    await page.goto("/next/insights");
    await page.locator('[data-card="stores"] a').click();
    await expect(page).toHaveURL(/\/next\/insights\/stores$/);
    const rank = page.locator("table.d-ins-rank");
    await expect(rank.locator("tbody tr:not(.d-ins-subrow)")).toHaveCount(3);
    expect(reads()).toBe(1);
    await page.getByRole("button", { name: c.last7 }).click();
    await expect(page).toHaveURL(new RegExp(`from=${iso(-6)}&to=${iso(0)}$`));
    await page.locator(".d-ins-currency select").selectOption("USD");
    await expect(page).toHaveURL(/currency=USD/);
    await page.locator(".d-ins-extra .d-switch input").click();
    await expect(page).toHaveURL(/currency=USD&compare=none$/);
    await expect(rank.locator("thead th")).toHaveCount(5);
    expect(reads()).toBe(4);
    await page.reload();
    await expect(rank.locator("thead th")).toHaveCount(5);
    await expect(page.locator(".d-ins-currency select")).toHaveValue("USD");
    expect(reads()).toBe(5);
    await page.goBack();
    await expect(page).toHaveURL(/currency=USD$/);
    await expect(rank.locator("thead th")).toHaveCount(6);
    await expect(page.locator(".d-ins-extra .d-switch input")).toBeChecked();
    // Back after a reload is one new read for the restored state.
    await expect.poll(reads).toBe(6);
    // A row picks the store the panel shows.
    await rank.locator("tbody tr").nth(1).locator(".d-ins-pick").click();
    await expect(page.locator(".d-ins-store h3")).toContainText("Nasr City Branch");
    expect(calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"))).toEqual([]);
  });

  test("Posting: from the home card, one verdict per day in words, a period, GET only", async ({
    page,
    appLocale,
  }) => {
    const c = insightsCopyFor(appLocale);
    const calls = await mockInsights(page);
    await page.goto("/next/insights");
    await page.locator('[data-card="posting"] a').click();
    await expect(page).toHaveURL(/\/next\/insights\/posting$/);
    const table = page.locator("table.d-ins-table");
    await expect(table.locator("tbody tr")).toHaveCount(8);
    await expect(table.locator("tbody td:last-child > span")).toHaveCount(8);
    await page.getByRole("button", { name: c.last10 }).click();
    await expect(page).toHaveURL(new RegExp(`from=${iso(-9)}&to=${iso(0)}$`));
    await expect(table.locator("tbody tr")).toHaveCount(10);
    expect(calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"))).toEqual([]);
  });

  test("a 500 shows the request id and Try again", async ({ page, appLocale }) => {
    const c = insightsCopyFor(appLocale);
    await mockInsights(page, "owner", 500);
    await page.goto("/next/insights/daily");
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("req-e2e-5001");
    await expect(alert.getByRole("button", { name: c.retry })).toBeVisible();
  });

  test("no sideways scroll at five widths; 44px targets at 390", async ({ page }) => {
    test.setTimeout(120_000);
    await mockInsights(page);
    for (const [w, h] of WIDTHS) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of PATHS) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        expect(await sideways(page), `${path} at ${w}px`).toBeLessThanOrEqual(0);
        if (w === 390) expect(await smallTargets(page), `${path} targets at 390`).toEqual([]);
      }
    }
  });

  test("axe finds nothing, light and dark", async ({ page, appLocale }) => {
    test.setTimeout(150_000);
    await mockInsights(page);
    for (const theme of ["light", "dark"] as const) {
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const [w, h] of [WIDTHS[0], WIDTHS[4]]) {
        await page.setViewportSize({ width: w, height: h });
        for (const path of PATHS) {
          await page.goto(path);
          await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
          await page.waitForLoadState("networkidle");
          await expectNoAxeViolations(page, `insights ${path} ${w} ${theme} ${appLocale}`);
        }
      }
    }
  });
});

test("review screenshots: five widths, light and dark (AC2)", async ({ page, appLocale }) => {
  test.skip(!SHOTS, "INSIGHTS_SHOTS_DIR not set");
  test.setTimeout(240_000);
  // The by-store fixture is served for 21–23 Oct: the page's "today" matches it.
  await page.clock.setFixedTime(new Date("2026-10-23T09:00:00Z"));
  await mockInsights(page);
  for (const theme of ["light", "dark"] as const) {
    await page.addInitScript((t) => {
      window.localStorage.setItem("rt.theme.v1:last", t);
      window.localStorage.setItem("rt.theme.v1:user:u1", t);
    }, theme);
    for (const [w, h] of WIDTHS) {
      await page.setViewportSize({ width: w, height: h });
      for (const view of ["home", "daily", "stores", "posting"]) {
        await page.goto(view === "home" ? "/next/insights" : `/next/insights/${view}`);
        await page.waitForLoadState("networkidle");
        await page.screenshot({
          path: `${SHOTS}/${view}-${w}-${theme}-${appLocale}.png`,
          fullPage: true,
        });
      }
    }
  }
});

test("review screenshots: the 429 and 500 states (AC2)", async ({ page, appLocale }) => {
  test.skip(!SHOTS, "INSIGHTS_SHOTS_DIR not set");
  for (const status of [429, 500]) {
    await mockInsights(page, "owner", status);
    for (const [w, h] of [WIDTHS[0], WIDTHS[4]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/next/insights/daily");
      await expect(page.getByRole("alert")).toBeVisible();
      await page.screenshot({
        path: `${SHOTS}/daily-${status}-${w}-${appLocale}.png`,
        fullPage: true,
      });
    }
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }
});

test.describe("VNext Insights: preview gate", () => {
  test("a cashier, a role VNext does not admit, never reaches the workspace (RT-1750)", async ({
    page,
    appLocale,
  }) => {
    const c = insightsCopyFor(appLocale);
    await mockInsights(page, "cashier");
    await page.goto("/next/insights");
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("heading", { level: 1, name: c.title })).toHaveCount(0);
  });
});
