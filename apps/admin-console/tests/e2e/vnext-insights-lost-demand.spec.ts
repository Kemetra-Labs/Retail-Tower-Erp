import { tFor } from "../../src/i18n/react";
import { insightsCopyFor } from "../../src/next/insights/copy";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";
import { sideways, smallTargets } from "./vnext-write-checks";

/**
 * RT-1835 Insights › Lost demand in the real shell (owner), against a mocked Backend-Core: one GET
 * with the URL's range and grouping, the received-only notice, a catalog name, a barcode and a typed
 * description, the low-stock link on the out-of-stock row, no sideways scroll and 44px targets, axe in
 * light. When `LOST_DEMAND_SHOTS_DIR` is set the review screenshots are written there (1440 and 390,
 * light, at 2x).
 */
const SHOTS = process.env.LOST_DEMAND_SHOTS_DIR;
const PRODUCT = "0195a3c4-0000-7000-8000-00000000aa01";
const UNNAMED = "0195a3c4-0000-7000-8000-00000000bb02";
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
const day = (d: number) => `2026-10-${String(d).padStart(2, "0")}`;
const ROWS: Record<string, unknown[]> = {
  item: [
    {
      key: { productId: PRODUCT },
      events: 12,
      quantity: 19,
      firstSeenDay: day(16),
      lastSeenDay: day(23),
    },
    {
      key: { barcode: "6221234567890" },
      events: 7,
      quantity: 9,
      firstSeenDay: day(17),
      lastSeenDay: day(22),
    },
    {
      key: { descriptionNormalized: "شاحن أزرق سريع" },
      events: 4,
      quantity: 4,
      firstSeenDay: day(18),
      lastSeenDay: day(21),
    },
    {
      key: { productId: UNNAMED },
      events: 2,
      quantity: 3,
      firstSeenDay: day(20),
      lastSeenDay: day(20),
    },
  ],
  reason: [
    {
      key: { reason: "out_of_stock" },
      events: 16,
      quantity: 24,
      firstSeenDay: day(16),
      lastSeenDay: day(23),
    },
    {
      key: { reason: "not_carried" },
      events: 9,
      quantity: 11,
      firstSeenDay: day(17),
      lastSeenDay: day(22),
    },
  ],
  store: [
    {
      key: { storeId: STORE },
      events: 25,
      quantity: 35,
      firstSeenDay: day(16),
      lastSeenDay: day(23),
    },
  ],
};

async function mockLostDemand(page: Page) {
  const calls: { method: string; url: string }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/")) calls.push({ method: r.method(), url: r.url() });
  });
  await mockRealisticApi(page, ctx);
  await page.route(`**/api/v1/catalog/products/${PRODUCT}`, (r) =>
    r.fulfill(json({ summary: { id: PRODUCT, name: "أرز مصري 1 كجم" } })),
  );
  await page.route(`**/api/v1/catalog/products/${UNNAMED}`, (r) =>
    r.fulfill(json({ error: { code: "not_found", message: "x" } }, 404)),
  );
  await page.route(/\/api\/v1\/catalog\/lost-demand\/summary(\?|$)/, (r) => {
    const u = new URL(r.request().url());
    const groupBy = u.searchParams.get("group_by") ?? "item";
    const rows = ROWS[groupBy] ?? [];
    return r.fulfill(
      json({
        from: u.searchParams.get("from"),
        to: u.searchParams.get("to"),
        groupBy,
        asOf: "2026-10-23T08:30:00Z",
        completeness: "received_only",
        scope: { storeCount: 1 },
        totals: { events: 25, quantity: 35 },
        rows,
        truncated: groupBy === "item",
        gaps: ["terminals_may_hold_unsent_events"],
      }),
    );
  });
  return calls;
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-10-23T09:00:00Z"));
});

test.describe("VNext Insights › Lost demand: owner", () => {
  test("one GET with the range and grouping; notice, rows and the low-stock link", async ({
    page,
    appLocale,
  }) => {
    const t = tFor(appLocale);
    const c = insightsCopyFor(appLocale);
    const calls = await mockLostDemand(page);
    await page.goto("/next/insights/lost-demand");
    const table = page.getByRole("table", { name: t("lostDemand.table.caption") });
    await expect(table).toBeVisible();
    await expect(page.getByRole("link", { name: c.tLostDemand })).toBeVisible();
    await expect(page.getByText(t("lostDemand.notice.received"))).toBeVisible();
    await expect(table.getByText("أرز مصري 1 كجم")).toBeVisible();
    await expect(table.getByText("6221234567890")).toBeVisible();
    await expect(table.getByText(t("lostDemand.subject.text"))).toBeVisible();
    const reads = calls.filter((x) => x.url.includes("/lost-demand/summary"));
    expect(reads).toHaveLength(1);
    expect(new URL(reads[0].url).search).toBe("?from=2026-10-16&to=2026-10-23&group_by=item");
    await page.getByLabel(t("lostDemand.groupBy.label")).selectOption("reason");
    await expect(page).toHaveURL(/group_by=reason/);
    const link = table.getByRole("link", { name: t("lostDemand.lowStock") });
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute("href", "/next/stock/low");
    expect(calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"))).toEqual([]);
  });

  test("no sideways scroll at 1440 and 390; 44px targets at 390; axe in light", async ({
    page,
    appLocale,
  }) => {
    test.setTimeout(120_000);
    await mockLostDemand(page);
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const q of ["", "?group_by=reason"]) {
        await page.goto(`/next/insights/lost-demand${q}`);
        await page.waitForLoadState("networkidle");
        expect(await sideways(page), `${q} at ${w}px`).toBeLessThanOrEqual(0);
        if (w === 390) expect(await smallTargets(page), `${q} targets at 390`).toEqual([]);
        await expectNoAxeViolations(page, `lost demand ${q} ${w} ${appLocale}`);
      }
    }
  });
});

test.describe("VNext Insights › Lost demand: review screenshots", () => {
  test.use({ deviceScaleFactor: 2 });
  test("1440 and 390, light", async ({ page, appLocale }) => {
    test.skip(!SHOTS, "LOST_DEMAND_SHOTS_DIR not set");
    test.setTimeout(120_000);
    await mockLostDemand(page);
    await page.addInitScript(() => {
      window.localStorage.setItem("rt.theme.v1:last", "light");
      window.localStorage.setItem("rt.theme.v1:user:u1", "light");
    });
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const [name, q] of [
        ["item", ""],
        ["reason", "?group_by=reason"],
        ["home", ""],
      ] as const) {
        await page.goto(name === "home" ? "/next/insights" : `/next/insights/lost-demand${q}`);
        await page.waitForLoadState("networkidle");
        await page.screenshot({
          path: `${SHOTS}/lost-demand-${name}-${w}-light-${appLocale}.png`,
          fullPage: true,
        });
      }
    }
  });
});
