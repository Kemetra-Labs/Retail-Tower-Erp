import { tFor } from "../../src/i18n/react";
import { todayCopyFor as todayCopy } from "../../src/next/today/copy";
import { catalogAnswerBody } from "../unit/ai-manager-catalog-fixtures";
import { answerBody } from "../unit/ai-manager-sales-fixtures";
import { shiftAnswerBody } from "../unit/ai-manager-shift-fixtures";
import { stockAnswerBody } from "../unit/ai-manager-stock-fixtures";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";
import { mockStockWhy } from "./stock-why-data";

/**
 * RT-1721: the VNext Today workspace against real role contexts, in both locales, with a mocked
 * Backend-Core (C-5). Owner sees every row; a store manager sees only what the role may read; the
 * RT-1720 audit read is never called; every read is a GET. When `TODAY_SHOTS_DIR` is set the same
 * journeys write the review screenshots there.
 */
const S1 = STORE;
const S2 = "0190f000-0000-7000-8000-0000000005a2";
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const ctx = (role: string, access: "all" | "specific" = "all") => ({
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
    {
      tenant_id: "t1",
      tenant_name: "Northstar Retail",
      role_code: role,
      store_access_kind: access,
    },
  ],
});

const iso = (offset: number) => {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + offset))
    .toISOString()
    .slice(0, 10);
};

function kpis(count: number, total: string, failed = 0) {
  return {
    receivedSales: { count, byCurrency: [{ currencyCode: "EGP", count, total }] },
    voids: { count: 0, byCurrency: [] },
    returns: { count: 0, byCurrency: [] },
    legacyRefunds: { count: 0, byCurrency: [] },
    syncStatus: { captured: 0, synced: count, failedRetryable: 0, failedNeedsRepair: 0 },
    erpPosting: { posted: count - failed - 1, pending: 1, failed, unknown: 0 },
    shiftCloses: {
      count: 0,
      normal: 0,
      forced: 0,
      withVariance: 0,
      approvalMissing: { yes: 0, no: 0, unknown: 0 },
    },
  };
}

type Kpis = ReturnType<typeof kpis>;

type Row = Record<string, unknown>;

function mergeCurrencies(a: Row[], b: Row[]): Row[] {
  const by = new Map<string, Row>();
  for (const row of [...a, ...b]) {
    const prev = by.get(String(row.currencyCode));
    by.set(
      String(row.currencyCode),
      prev
        ? {
            ...prev,
            count: Number(prev.count) + Number(row.count),
            total: (Number(prev.total) + Number(row.total)).toFixed(4),
          }
        : { ...row },
    );
  }
  return [...by.values()];
}

function addKpi(a: unknown, b: unknown): unknown {
  if (typeof a === "number" && typeof b === "number") return a + b;
  if (Array.isArray(a) && Array.isArray(b)) return mergeCurrencies(a, b);
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return a;
  const left = a as Row;
  const right = b as Row;
  return Object.fromEntries(Object.keys(left).map((k) => [k, addKpi(left[k], right[k])]));
}

/** Field-wise sum of KPI blocks, so the scope totals are exactly what the store rows add up to. */
const sumKpis = (list: Kpis[]): Kpis => list.reduce((acc, k) => addKpi(acc, k) as Kpis);

function summary(storeId: string | null) {
  const days = (scale: number) =>
    Array.from({ length: 15 }, (_, i) => ({
      businessDate: iso(i - 13),
      kpis: kpis(40 + i * scale, `${(8000 + i * 350 * scale).toFixed(4)}`, i === 14 ? 2 : 0),
    }));
  const stores = (storeId ? [storeId] : [S1, S2]).map((ref, n) => ({
    storeRef: ref,
    storeTimezone: "Africa/Cairo",
    currentBusinessDate: iso(1),
    days: days(1 + n),
    rangeTotals: kpis(900, "250000.0000", n === 0 ? 3 : 0),
  }));
  const scopeDays = stores[0].days.map((d, i) => ({
    businessDate: d.businessDate,
    kpis: sumKpis(stores.map((s) => s.days[i].kpis)),
  }));
  return {
    scope: storeId ? "store" : "all_in_scope",
    storeRef: storeId,
    from: iso(-14),
    to: iso(2),
    asOf: new Date().toISOString(),
    completeness: "received_only",
    stores,
    nextCursor: null,
    scopeTotals: {
      storeCount: stores.length,
      days: scopeDays,
      rangeTotals: sumKpis(stores.map((s) => s.rangeTotals)),
    },
  };
}

const till = (id: string, storeId: string, liveness: string) => ({
  deviceId: id,
  storeId,
  label: `Till ${id.slice(-1)}`,
  trustState: "active",
  appVersion: "0.1.7",
  updateChannel: "stable",
  updateState: "idle",
  pendingVersion: null,
  schemaHead: null,
  sourceClockAt: null,
  heartbeatAt: null,
  secondsSinceHeartbeat: null,
  liveness,
  compliance: "compliant",
  minSupportedVersion: null,
});

/** The full contract body: every component healthy unless a test says otherwise (RTV-27). */
function systemStatus(over: Record<string, unknown> = {}) {
  const observedAt = new Date().toISOString();
  const ok = (reason: string, link: string) => ({
    state: "ok",
    reason,
    observedAt,
    link,
    facts: null,
  });
  return {
    asOf: observedAt,
    overall: "ok",
    components: {
      server: { state: "ok", reason: "answered", observedAt, link: "none" },
      saleSync: ok("keeping_up", "sale_sync_ops"),
      erpConnector: ok("heartbeat_fresh", "erp_connection"),
      shipmentTransfers: ok("keeping_up", "none"),
      ...over,
    },
  };
}

/** One row of the reorder read, as the server sends it (RTV-39). */
const reorderRow = (id: string, storeId: string, over: Record<string, unknown> = {}) => ({
  storeId,
  storeName: storeId === S1 ? "Cairo Festival City" : "Maadi",
  storeStatus: "active",
  productId: id,
  productName: `Product ${id}`,
  stockingUnit: "ea",
  sellableOnHand: "40.0000",
  inboundInTransit: "0.0000",
  unitsSold: "56.0000",
  unitMismatchLines: 0,
  window: { from: "2026-11-25", to: "2026-12-22" },
  coveredDays: 28,
  shortHistory: false,
  velocityPerDay: "2.0000",
  coverState: "ok",
  trust: {
    state: "trusted",
    reason: null,
    salesLowerStock: true,
    lastCountedAt: "2026-12-01T08:00:00Z",
  },
  daysOfCover: "20.0",
  askedButUnavailable: { events: 0, quantityRequested: 0 },
  velocityMayUnderstate: false,
  suggestedQuantity: "0.0000",
  ...over,
});
const FINE = [reorderRow("fine", S1)];
const SHORT = [
  reorderRow("gone", S1, {
    productName: "Basmati rice 5 kg",
    sellableOnHand: "0.0000",
    daysOfCover: "0.0",
    suggestedQuantity: "14.0000",
  }),
  reorderRow("short", S2, {
    productName: "Olive oil 1 L",
    sellableOnHand: "5.0000",
    daysOfCover: "2.5",
    suggestedQuantity: "9.0000",
  }),
  // Short on the shelf, but a transfer on its way covers it: not counted.
  reorderRow("coming", S2, {
    sellableOnHand: "6.0000",
    inboundInTransit: "50.0000",
    daysOfCover: "3.0",
  }),
];

async function setReorder(page: Page, rows: unknown[], nextCursor: string | null = null) {
  await page.route("**/api/v1/inventory/reorder-suggestions**", (r) =>
    r.fulfill(
      json({
        rows,
        nextCursor,
        asOf: new Date().toISOString(),
        targetCoverDays: 7,
        window: { from: "2026-11-25", to: "2026-12-22" },
        completeness: "received_only",
        gaps: ["terminals_may_hold_unsent_sales"],
        salesLowerStock: true,
      }),
    ),
  );
}

async function mockToday(page: Page, base: ReturnType<typeof ctx>) {
  const calls: { method: string; url: string }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/")) calls.push({ method: r.method(), url: r.url() });
  });
  await mockRealisticApi(page, base);
  let active: string | null = null;
  await page.route("**/api/v1/context/me", (r) =>
    r.fulfill(
      json({
        ...base,
        active_store: active
          ? { id: active, name: active === S1 ? "Cairo Festival City" : "Maadi" }
          : null,
      }),
    ),
  );
  await page.route("**/api/v1/context/store", (r) => {
    active =
      r.request().method() === "POST"
        ? (r.request().postDataJSON() as { store_id: string }).store_id
        : null;
    return r.fulfill(json({}));
  });
  await page.route("**/api/v1/stores", (r) =>
    r.fulfill(
      json([
        {
          id: S1,
          code: "CFC",
          name: "Cairo Festival City",
          is_active: true,
          timezone: "Africa/Cairo",
        },
        { id: S2, code: "MAD", name: "Maadi", is_active: true, timezone: "Africa/Cairo" },
      ]),
    ),
  );
  await page.route("**/api/v1/sales-summary**", (r) => {
    const store = new URL(r.request().url()).searchParams.get("store_id");
    return r.fulfill(json(summary(store)));
  });
  await page.route("**/api/v1/device-health**", (r) =>
    r.fulfill(
      json({
        items: [till("d1", S1, "online"), till("d2", S1, "offline"), till("d3", S2, "online")],
        nextCursor: null,
      }),
    ),
  );
  await setReorder(page, FINE);
  await page.route("**/api/v1/open-shifts/summary", (r) =>
    r.fulfill(
      json({
        openShiftCount: 3,
        staleShiftCount: 1,
        eligibleShiftCount: 1,
        staleThresholdMinutes: 720,
        truncated: false,
        stores: [
          { storeId: S1, openShiftCount: 2, staleShiftCount: 1, eligibleShiftCount: 1 },
          { storeId: S2, openShiftCount: 1, staleShiftCount: 0, eligibleShiftCount: 0 },
        ],
      }),
    ),
  );
  await page.route("**/api/v1/catalog/erpnext-reconciliation/negative-on-hand/stores**", (r) =>
    r.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.route("**/api/v1/inventory/low-stock**", (r) =>
    r.fulfill(
      json({
        asOf: new Date().toISOString(),
        completeness: "received_only",
        storeId: null,
        limit: 10,
        evaluatedCount: 40,
        belowReorderCount: 6,
        salesLowerStock: true,
        criticalCount: 2,
        unknownOnHandCount: 0,
        negativeOnHandCount: 0,
        truncated: false,
        items: [
          {
            storeId: S1,
            storeName: "Cairo Festival City",
            storeStatus: "active",
            productId: "p1",
            productName: "Olive oil 1L",
            stockingUnit: "box",
            sellableOnHand: "2.0000",
            reorderLevel: "10.0000",
            criticalLevel: "3.0000",
            thresholdSource: "tenant",
            band: "critical",
            levelRatio: "0.2000",
            trust: {
              state: "trusted",
              reason: null,
              salesLowerStock: true,
              lastCountedAt: "2026-12-01T08:00:00Z",
            },
          },
        ],
      }),
    ),
  );
  await page.route("**/api/v1/system-status", (r) => r.fulfill(json(systemStatus())));
  // RTV-82: no store is out of pattern. RTV-83: the morning summary email is off.
  await page.route("**/api/v1/unusual-results**", (r) =>
    r.fulfill(
      json({
        scope: "all_in_scope",
        storeRef: null,
        asOf: new Date().toISOString(),
        completeness: "received_only",
        weeks: 8,
        minWeeks: 4,
        storesInScope: 2,
        storesNotJudged: 0,
        truncated: false,
        stores: [],
      }),
    ),
  );
  await page.route("**/api/v1/morning-briefing/email", (r) =>
    r.fulfill(json({ enabled: false, locale: "en", sending: false })),
  );
  // Count sessions already on: the "counts" source (RT-1733) leaves its row out, as for a live tenant.
  // RTV-30: no write-off waits, and none of the caller's expired.
  await page.route("**/api/inventory/v1/write-off-requests**", (r) =>
    r.fulfill(
      json({
        items: [],
        nextCursor: null,
        waitingCount: 0,
        blockedCount: 0,
        oldestWaitingAt: null,
        ownExpiredCount: 0,
      }),
    ),
  );
  await page.route("**/api/inventory/v1/settings/count-sessions", (r) =>
    r.fulfill(json({ enabled: true, changedAt: null, changedBy: null })),
  );
  return calls;
}

test.describe("VNext Today: owner", () => {
  test("shows the day, the queue and the stores, reads only, never the audit read", async ({
    page,
    appLocale,
  }) => {
    const c = todayCopy(appLocale);
    const calls = await mockToday(page, ctx("owner"));
    await page.goto("/next");
    await expect(page.getByRole("heading", { level: 1, name: c.title })).toBeVisible();
    await expect(page.getByRole("region", { name: c.pulseLabel })).toContainText(c.currency("EGP"));
    await expect(page.getByText(c.source.posting.title)).toBeVisible();
    await expect(page.getByText(c.source.stale.title)).toBeVisible();
    // With no record selected the side cards are there (a truthy empty panel once hid them).
    await expect(page.locator("#d-today-trend")).toBeVisible();
    await expect(page.locator("#d-today-posting")).toBeVisible();
    // The force-closed row is off until RT-1720 reports verified.
    await expect(page.getByText(c.source.forced.title)).toHaveCount(0);
    expect(calls.some((x) => x.url.includes("/audit/events"))).toBe(false);
    expect(calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"))).toEqual([]);
  });

  test("opening a row shows its record panel; Refresh re-reads once", async ({
    page,
    appLocale,
  }) => {
    const c = todayCopy(appLocale);
    const calls = await mockToday(page, ctx("owner"));
    await page.goto("/next");
    await page
      .getByRole("link", { name: new RegExp(c.source.posting.title) })
      .first()
      .click();
    await expect(page).toHaveURL(/sel=posting/);
    const before = calls.filter((x) => x.url.includes("sales-summary")).length;
    await page.getByRole("button", { name: c.refresh }).first().click();
    await expect
      .poll(() => calls.filter((x) => x.url.includes("sales-summary")).length)
      .toBeGreaterThan(before);
  });

  test("on a phone the record sheet holds focus and the page behind is inert", async ({
    page,
    appLocale,
  }) => {
    const c = todayCopy(appLocale);
    await mockToday(page, ctx("owner"));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/next");
    const opener = page.getByRole("link", { name: new RegExp(c.source.posting.title) }).first();
    await opener.click();
    const sheet = page.locator("#d-today-panel-h");
    await expect(sheet).toBeVisible();
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => !!document.activeElement?.closest(".d-today-panel"))).toBe(
        true,
      );
    }
    await expect(page.locator(".d-stack").first()).toHaveAttribute("inert", "");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(page.locator(".d-stack").first()).not.toHaveAttribute("inert", "");
    // RT-1802: inert is lifted before focus returns, so the row that opened the sheet has it.
    await expect(opener).toBeFocused();
  });

  test("the store list scopes the page: This store view has tills and receipts", async ({
    page,
    appLocale,
  }) => {
    const c = todayCopy(appLocale);
    await mockToday(page, ctx("owner"));
    await page.goto("/next");
    await page
      .getByRole("button", { name: /Cairo Festival City|فرع|Maadi/ })
      .first()
      .click();
    await expect(page.getByRole("heading", { level: 1, name: c.title })).toBeVisible();
  });

  test("axe finds nothing, light and dark", async ({ page, appLocale }) => {
    await mockToday(page, ctx("owner"));
    for (const theme of ["light", "dark"] as const) {
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      await page.goto("/next");
      await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoAxeViolations(page, `today ${theme} ${appLocale}`);
    }
  });

  test("no horizontal overflow at 1440, 1024, 390 and 320; Refresh stays 44 px", async ({
    page,
  }) => {
    await mockToday(page, ctx("owner"));
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
      [320, 640],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/next");
      await page.waitForLoadState("networkidle");
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(over, `${w}px`).toBeLessThanOrEqual(0);
      if (w <= 390) {
        const box = await page
          .getByRole("button", { name: /Refresh|تحديث/ })
          .first()
          .boundingBox();
        expect(box?.width ?? 0, `Refresh width at ${w}px`).toBeGreaterThanOrEqual(44);
      }
    }
  });
});

/** Every source answers and finds nothing: the one state that reads "all clear". */
async function mockNothingFound(page: Page) {
  const empty = { items: [], nextCursor: null, next_cursor: null };
  await page.route("**/api/v1/shift-closes**", (r) => r.fulfill(json(empty)));
  await page.route("**/api/v1/catalog/unknown-items**", (r) => r.fulfill(json(empty)));
  await page.route("**/api/v1/catalog/sale-sync-ops/quarantined-sales**", (r) =>
    r.fulfill(json(empty)),
  );
  await page.route("**/api/v1/open-shifts/summary", (r) =>
    r.fulfill(
      json({
        openShiftCount: 0,
        staleShiftCount: 0,
        eligibleShiftCount: 0,
        staleThresholdMinutes: 720,
        truncated: false,
        stores: [],
      }),
    ),
  );
  await page.route("**/api/v1/inventory/low-stock**", (r) =>
    r.fulfill(
      json({
        asOf: new Date().toISOString(),
        completeness: "received_only",
        storeId: null,
        limit: 10,
        evaluatedCount: 40,
        belowReorderCount: 0,
        salesLowerStock: true,
        criticalCount: 0,
        unknownOnHandCount: 0,
        negativeOnHandCount: 0,
        truncated: false,
        items: [],
      }),
    ),
  );
  await page.route("**/api/v1/device-health**", (r) =>
    r.fulfill(
      json({
        items: [till("d1", S1, "online"), till("d2", S1, "online"), till("d3", S2, "online")],
        nextCursor: null,
      }),
    ),
  );
  await page.route("**/api/v1/sales-summary**", (r) => {
    const s = summary(new URL(r.request().url()).searchParams.get("store_id"));
    const healthy = (k: ReturnType<typeof kpis>) => ({
      ...k,
      erpPosting: { posted: k.receivedSales.count, pending: 0, failed: 0, unknown: 0 },
    });
    for (const x of s.stores) {
      x.days = x.days.map((d) => ({ ...d, kpis: healthy(d.kpis) }));
      x.rangeTotals = healthy(x.rangeTotals);
    }
    s.scopeTotals.days = s.scopeTotals.days.map((d) => ({ ...d, kpis: healthy(d.kpis) }));
    s.scopeTotals.rangeTotals = healthy(s.scopeTotals.rangeTotals);
    return r.fulfill(json(s));
  });
}

const digitsOf = (text: string): number => Number(text.replace(/[^\d]/g, ""));

test.describe("VNext Today: Stores now fits its panel (RT-1721 final)", () => {
  // The Issue types column matters more than last week's comparison, so the comparison gives way
  // first: at every desktop and laptop width the whole table fits without an inner scroll.
  for (const width of [1024, 1100, 1181, 1280, 1366, 1381, 1440, 1920]) {
    test(`no clipped column at ${width}px`, async ({ page, appLocale }) => {
      const c = todayCopy(appLocale);
      await mockToday(page, ctx("owner"));
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/next");
      const wrap = page.locator("section[aria-labelledby=d-today-stores] .d-tablewrap");
      await expect(wrap).toBeVisible();
      await page.waitForLoadState("networkidle");
      const fit = await wrap.evaluate((el) => {
        const th = Array.from(el.querySelectorAll("th")).at(-1);
        const box = el.getBoundingClientRect();
        const last = th?.getBoundingClientRect();
        return {
          overflow: el.scrollWidth - el.clientWidth,
          inside: !!last && last.left >= box.left - 1 && last.right <= box.right + 1,
          label: th?.textContent ?? "",
        };
      });
      expect(fit.overflow, `inner scroll at ${width}px`).toBeLessThanOrEqual(1);
      expect(fit.inside, `last column inside the panel at ${width}px`).toBe(true);
      expect(fit.label).toBe(c.issueTypes);
    });
  }
});

test.describe("VNext Today: consistency and honest states (RT-1721 corrective)", () => {
  test("the headline equals the sum of the store rows", async ({ page, appLocale }) => {
    const c = todayCopy(appLocale);
    await mockToday(page, ctx("owner"));
    await page.goto("/next");
    const pulse = page.getByRole("region", { name: c.pulseLabel });
    await expect(pulse).toContainText(c.currency("EGP"));
    const receipts = digitsOf(
      await pulse.locator(`div:has(> dt:text-is("${c.receipts}")) > dd`).innerText(),
    );
    const sales = digitsOf(
      (await pulse.innerText()).split(c.currency("EGP"))[0].split("\n").pop() ?? "",
    );
    const rows = page.locator("section[aria-labelledby=d-today-stores] table tbody tr");
    await expect(rows).toHaveCount(2);
    let rowReceipts = 0;
    let rowSales = 0;
    for (const row of await rows.all()) {
      rowSales += digitsOf(
        (await row.locator("td").nth(1).innerText()).split(c.currency("EGP"))[0],
      );
      rowReceipts += digitsOf(await row.locator("td").nth(2).innerText());
    }
    expect(receipts).toBeGreaterThan(0);
    expect(receipts).toBe(rowReceipts);
    expect(sales).toBe(rowSales);
  });

  test("the receipts table has no empty currency brackets", async ({ page, appLocale }) => {
    const c = todayCopy(appLocale);
    await mockToday(page, ctx("owner"));
    await page.goto("/next");
    await page
      .locator("section[aria-labelledby=d-today-stores] table tbody button")
      .first()
      .click();
    await expect(page.getByRole("heading", { level: 2, name: c.latestReceipts })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: c.receiptCol })).toBeVisible();
    for (const head of await page.locator("th").allTextContents()) expect(head).not.toContain("()");
  });

  test("a failed summary says so in Stores now, never an empty table", async ({
    page,
    appLocale,
  }) => {
    const c = todayCopy(appLocale);
    await mockToday(page, ctx("owner"));
    await page.route("**/api/v1/sales-summary**", (r) =>
      r.fulfill({ status: 500, contentType: "application/json", body: "{}" }),
    );
    await page.goto("/next");
    const stores = page.locator("section[aria-labelledby=d-today-stores]");
    await expect(stores).toContainText(c.couldNot);
    await expect(stores.locator("tbody tr")).toHaveCount(0);
  });

  test("when every read fails no count reads 0+, it reads as unknown", async ({
    page,
    appLocale,
  }) => {
    const c = todayCopy(appLocale);
    await mockToday(page, ctx("owner"));
    for (const path of [
      "sales-summary",
      "shift-closes",
      "catalog/unknown-items",
      "inventory/low-stock",
      "inventory/reorder-suggestions",
      "catalog/sale-sync-ops/quarantined-sales",
      "open-shifts/summary",
      "device-health",
    ]) {
      await page.route(`**/api/v1/${path}**`, (r) =>
        r.fulfill({ status: 500, contentType: "application/json", body: "{}" }),
      );
    }
    await page.goto("/next");
    await expect(page.getByText(c.couldNot).first()).toBeVisible();
    await expect(page.locator("[data-ui=vnext]")).not.toContainText(/\b0\+/);
  });

  test("all clear needs every read to succeed and find nothing", async ({ page, appLocale }) => {
    const c = todayCopy(appLocale);
    await mockToday(page, ctx("owner"));
    await mockNothingFound(page);
    await page.goto("/next");
    await expect(page.getByText(c.allClear)).toBeVisible();
    await expect(page.getByText(c.couldNot)).toHaveCount(0);
    // The page tells one story: every till is online and nothing is flagged as not sending.
    await expect(page.getByText(c.notSending(1))).toHaveCount(0);
    await expect(page.locator("section[aria-label]").first()).toContainText("3/3");
    // One failed read takes the all-clear away again, whatever the others found.
    await page.route("**/api/v1/catalog/unknown-items**", (r) =>
      r.fulfill({ status: 500, contentType: "application/json", body: "{}" }),
    );
    await page.getByRole("button", { name: c.refresh }).first().click();
    await expect(page.getByText(c.couldNot).first()).toBeVisible();
    await expect(page.getByText(c.allClear)).toHaveCount(0);
  });

  test("a store-limited member sees only the granted store, by name", async ({
    page,
    appLocale,
  }) => {
    const base = ctx("owner", "specific");
    await mockToday(page, {
      ...base,
      memberships: base.memberships.map((m) => ({ ...m, accessible_store_ids: [S1] })),
    });
    await page.route("**/api/v1/sales-summary**", (r) => {
      const full = summary(S1);
      return r.fulfill(json({ ...full, scope: "all_in_scope", storeRef: null }));
    });
    await page.goto("/next");
    const rows = page.locator("section[aria-labelledby=d-today-stores] table tbody tr");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Cairo Festival City");
    await expect(page.getByText("Maadi")).toHaveCount(0);
    void appLocale;
  });

  test("stores the list does not name stay distinguishable", async ({ page, appLocale }) => {
    await mockToday(page, ctx("owner"));
    await page.route("**/api/v1/stores", (r) => r.fulfill(json([])));
    await page.goto("/next");
    const buttons = page.locator("section[aria-labelledby=d-today-stores] table tbody button");
    await expect(buttons).toHaveCount(2);
    const [a, b] = await buttons.allInnerTexts();
    expect(a).not.toBe(b);
    void appLocale;
  });
});

test.describe("VNext Today: screenshots", () => {
  test.skip(!process.env.TODAY_SHOTS_DIR, "set TODAY_SHOTS_DIR to write the review screenshots");
  test("capture", async ({ page, appLocale }) => {
    const dir = process.env.TODAY_SHOTS_DIR as string;
    await mockToday(page, ctx("owner"));
    for (const theme of ["light", "dark"] as const) {
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const [name, w, h] of [
        ["desktop", 1440, 900],
        ["tablet", 1024, 768],
        ["phone", 390, 844],
      ] as const) {
        await page.setViewportSize({ width: w, height: h });
        await page.goto("/next");
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(400);
        await page.screenshot({
          path: `${dir}/today-${appLocale}-${theme}-${name}.png`,
          fullPage: true,
        });
      }
    }
  });
});

/**
 * RT-1810 Residue R1 (UX/UI council 2026-12-13): no reorder row while no level is configured, and a
 * store's dot is green only when healthy is established; on a desktop and on a phone.
 */
test.describe("VNext Today: truth residue (RT-1810 R1)", () => {
  const TRUTH_SHOTS = process.env.TRUTH_SHOTS_DIR;
  const lowBody = (over: Record<string, unknown>) => ({
    asOf: new Date().toISOString(),
    completeness: "received_only",
    storeId: null,
    limit: 10,
    belowReorderCount: 0,
    salesLowerStock: true,
    criticalCount: 0,
    unknownOnHandCount: 0,
    negativeOnHandCount: 0,
    truncated: false,
    items: [],
    ...over,
  });
  const queue = (page: Page) => page.locator("[data-ui=vnext] main");
  const stores = (page: Page) =>
    page.locator("section[aria-labelledby=d-today-stores] :is(tbody tr, li):visible");
  const dots = (page: Page) =>
    page.locator("section[aria-labelledby=d-today-stores] .d-dot:visible");

  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    test(`not configured leaves the reorder row out; nothing judgeable keeps it unknown, ${w}px`, async ({
      page,
      appLocale,
    }) => {
      const c = todayCopy(appLocale);
      await mockToday(page, ctx("owner"));
      await page.setViewportSize({ width: w, height: h });
      await page.route("**/api/v1/inventory/low-stock**", (r) =>
        r.fulfill(json(lowBody({ evaluatedCount: 0 }))),
      );
      await page.goto("/next");
      await page.waitForLoadState("networkidle");
      await expect(queue(page).getByText(c.storesNow).first()).toBeVisible();
      await expect(queue(page).getByText(c.source.low.title)).toHaveCount(0);
      if (TRUTH_SHOTS) {
        await page.screenshot({
          path: `${TRUTH_SHOTS}/today-low-unconfigured-${w}-${appLocale}.png`,
          fullPage: true,
        });
      }
      await page.route("**/api/v1/inventory/low-stock**", (r) =>
        r.fulfill(json(lowBody({ evaluatedCount: 5, unknownOnHandCount: 5 }))),
      );
      await page.getByRole("button", { name: c.refresh }).first().click();
      const row = queue(page).locator(".d-today-row").filter({ hasText: c.source.low.title });
      await expect(row.first()).toContainText(c.noFigure);
      await expect(row.first().locator(".n")).not.toContainText("0");
    });

    test(`a low item whose stock is not reliable says so in the panel, ${w}px (RTV-61)`, async ({
      page,
      appLocale,
    }) => {
      const c = todayCopy(appLocale);
      const t = tFor(appLocale);
      const item = (id: string, productName: string, trust: object) => ({
        storeId: S1,
        storeName: "Cairo Festival City",
        storeStatus: "active",
        productId: id,
        productName,
        stockingUnit: "box",
        sellableOnHand: "2.0000",
        reorderLevel: "10.0000",
        criticalLevel: "3.0000",
        thresholdSource: "tenant",
        band: "critical",
        levelRatio: "0.2000",
        trust: {
          state: "trusted",
          reason: null,
          salesLowerStock: true,
          lastCountedAt: null,
          ...trust,
        },
      });
      const items = [
        item("p1", "Olive oil 1L", {}),
        item("p2", "Rice 5kg", { state: "not_trusted", reason: "never_counted" }),
      ];
      await mockToday(page, ctx("owner"));
      await page.setViewportSize({ width: w, height: h });
      await page.route("**/api/v1/inventory/low-stock**", (r) =>
        r.fulfill(
          json(lowBody({ evaluatedCount: 5, belowReorderCount: 2, criticalCount: 2, items })),
        ),
      );
      await page.goto("/next");
      const row = queue(page).locator(".d-today-row").filter({ hasText: c.source.low.title });
      await row.first().getByRole("link").click();
      const panel = page.locator(".d-today-panel");
      await expect(panel).toContainText("Rice 5kg");
      await expect(panel.getByText(t("stockWhy.notReliable"))).toHaveCount(1);
      await expectNoAxeViolations(page, `today low ${w} ${appLocale}`);
    });

    test(`a store the list no longer names is never green, ${w}px`, async ({ page, appLocale }) => {
      const c = todayCopy(appLocale);
      await mockToday(page, ctx("owner"));
      await page.setViewportSize({ width: w, height: h });
      // Maadi is no longer in the store list; every read succeeds.
      await page.route("**/api/v1/stores", (r) =>
        r.fulfill(
          json([
            {
              id: S1,
              code: "CFC",
              name: "Cairo Festival City",
              is_active: true,
              timezone: "Africa/Cairo",
            },
          ]),
        ),
      );
      await page.goto("/next");
      await page.waitForLoadState("networkidle");
      const gone = stores(page).filter({ hasText: c.unlistedStore });
      await expect(gone).toHaveCount(1);
      await expect(gone.locator(".d-dot")).toHaveClass("d-dot d-dot--off");
      if (TRUTH_SHOTS) {
        await page.screenshot({
          path: `${TRUTH_SHOTS}/today-stores-unlisted-${w}-${appLocale}.png`,
          fullPage: true,
        });
      }
    });

    test(`one failed read leaves no store green, ${w}px`, async ({ page, appLocale }) => {
      await mockToday(page, ctx("owner"));
      await page.setViewportSize({ width: w, height: h });
      await page.route("**/api/v1/catalog/unknown-items**", (r) =>
        r.fulfill({ status: 500, contentType: "application/json", body: "{}" }),
      );
      await page.goto("/next");
      await page.waitForLoadState("networkidle");
      await expect(dots(page)).toHaveCount(2);
      for (const cls of await dots(page).evaluateAll((els) => els.map((e) => e.className))) {
        expect(cls, "a green dot without proof").toContain("d-dot--");
      }
      if (TRUTH_SHOTS) {
        await page.screenshot({
          path: `${TRUTH_SHOTS}/today-stores-failed-read-${w}-${appLocale}.png`,
          fullPage: true,
        });
      }
    });
  }
});

/**
 * RTV-27: with every other source healthy and empty, a reported failure (or a check that did not
 * answer) is never "Nothing is waiting for you" and never a green store, and a normal shift is never
 * an alarm. On a desktop and on a phone, in both languages.
 */
test.describe("VNext Today: tells the truth both ways (RTV-27)", () => {
  const SHOTS = process.env.TRUTH_SHOTS_DIR;
  interface SyncFacts {
    undeliveredCount: number;
    oldestUndeliveredAgeSeconds: number | null;
    needsRepairCount: number;
  }
  const saleSync = (state: string, reason: string) => ({
    saleSync: {
      state,
      reason,
      observedAt: null,
      link: "sale_sync_ops",
      facts:
        state === "unknown"
          ? null
          : ({
              undeliveredCount: 40,
              oldestUndeliveredAgeSeconds: 7260,
              needsRepairCount: 0,
            } as SyncFacts | null),
    },
  });
  const erpConnector = (state: string, reason: string) => ({
    erpConnector: {
      state,
      reason,
      observedAt: null,
      link: "erp_connection",
      facts: {
        registeredCount: 1,
        enabledCount: 1,
        healthyCount: 0,
        staleCount: 1,
        neverSeenCount: 0,
        erpUnreachableReportedCount: 0,
      },
    },
  });
  const setStatus = (page: Page, over: Record<string, unknown>) =>
    page.route("**/api/v1/system-status", (r) => r.fulfill(json(systemStatus(over))));
  const row = (page: Page, title: string) =>
    page
      .locator("#d-today-needs, section[aria-labelledby=d-today-needs]")
      .locator(".d-today-row")
      .filter({ hasText: title });
  const greenDots = (page: Page) =>
    page.locator("section[aria-labelledby=d-today-stores] .d-dot:not([class*='d-dot--']):visible");
  async function open(page: Page, w: number, h: number) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/next");
    await page.waitForLoadState("networkidle");
  }
  async function shot(page: Page, name: string) {
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
  }

  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    test(`ERPNext down is Act now, opens the connection screen, ${w}px`, async ({
      page,
      appLocale,
    }) => {
      const c = todayCopy(appLocale);
      await mockToday(page, ctx("owner"));
      await mockNothingFound(page);
      await setStatus(page, erpConnector("down", "heartbeat_stale"));
      await open(page, w, h);
      const it = row(page, c.signal.heartbeat_stale.title);
      await expect(it).toContainText(c.wholeBusiness);
      await expect(page.locator(".d-today-tier--crit")).toContainText(c.tier.crit);
      await expect(page.getByText(c.allClear)).toHaveCount(0);
      await expect(greenDots(page)).toHaveCount(0);
      await shot(page, `rtv27-erp-down-${w}-${appLocale}`);
      await it.getByRole("link").click();
      const panel = page.locator(".d-today-panel");
      await expect(panel).toContainText(c.wholeBusiness);
      await expect(panel.locator(".d-insp__a a")).toHaveAttribute("href", "/erp-connection");
      await expectNoAxeViolations(page, `today erp down ${w} ${appLocale}`);
    });

    test(`stalled sales say how many and how long, and claim no screen, ${w}px`, async ({
      page,
      appLocale,
    }) => {
      const c = todayCopy(appLocale);
      await mockToday(page, ctx("owner"));
      await mockNothingFound(page);
      await setStatus(page, saleSync("down", "queue_stalled"));
      await open(page, w, h);
      const it = row(page, c.signal.queue_stalled.title);
      await expect(it.locator(".n")).toContainText("40");
      await expect(it).toContainText(c.signal.queue_stalled.why({ ageSeconds: 7260 }));
      await it.getByRole("link").click();
      const action = page.locator(".d-today-panel .d-insp__a");
      await expect(action).toContainText(c.noScreen);
      await expect(action.getByRole("link")).toHaveCount(0);
      await shot(page, `rtv27-stalled-${w}-${appLocale}`);
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(over).toBeLessThanOrEqual(0);
    });

    test(`a check that timed out can be tried again, ${w}px`, async ({ page, appLocale }) => {
      const c = todayCopy(appLocale);
      await mockToday(page, ctx("owner"));
      await mockNothingFound(page);
      await setStatus(page, saleSync("unknown", "check_timed_out"));
      await open(page, w, h);
      const it = row(page, c.source.salesync.title);
      await expect(it).toContainText(c.couldNot);
      await expect(page.getByText(c.allClear)).toHaveCount(0);
      await expect(greenDots(page)).toHaveCount(0);
      await setStatus(page, {});
      await it.getByRole("button", { name: c.retry }).click();
      await expect(page.getByText(c.allClear)).toBeVisible();
      await expect(greenDots(page)).toHaveCount(2);
    });

    test(`a silent till names its store, for an owner and a store manager, ${w}px`, async ({
      page,
      appLocale,
    }) => {
      const c = todayCopy(appLocale);
      for (const role of ["owner", "store_manager"]) {
        await page.unrouteAll({ behavior: "ignoreErrors" });
        await mockToday(page, ctx(role));
        await mockNothingFound(page);
        await page.route("**/api/v1/device-health**", (r) =>
          r.fulfill(
            json({
              items: [
                { ...till("d1", S1, "offline"), secondsSinceHeartbeat: 3 * 86400 },
                till("d2", S2, "online"),
              ],
              nextCursor: null,
            }),
          ),
        );
        await open(page, w, h);
        const it = row(page, c.source.tills.title);
        await expect(it).toHaveCount(1);
        await expect(page.getByText(c.allClear)).toHaveCount(0);
        await expect(greenDots(page)).toHaveCount(1);
        await it.getByRole("link").click();
        const panel = page.locator(".d-today-panel");
        await expect(panel).toContainText("Cairo Festival City");
        await expect(panel).toContainText(c.lastSignal(3 * 86400));
        await expect(panel.locator(".d-insp__a a")).toHaveAttribute(
          "href",
          `/next/network/devices?store=${S1}`,
        );
        await shot(page, `rtv27-till-${role}-${w}-${appLocale}`);
      }
    });

    test(`a live shift past the threshold is no alarm; a stuck one is, ${w}px`, async ({
      page,
      appLocale,
    }) => {
      const c = todayCopy(appLocale);
      await mockToday(page, ctx("owner"));
      await mockNothingFound(page);
      const shifts = (eligible: number) =>
        page.route("**/api/v1/open-shifts/summary", (r) =>
          r.fulfill(
            json({
              openShiftCount: 1,
              staleShiftCount: 1,
              eligibleShiftCount: eligible,
              staleThresholdMinutes: 15,
              truncated: false,
              stores: [
                {
                  storeId: S1,
                  openShiftCount: 1,
                  staleShiftCount: 1,
                  eligibleShiftCount: eligible,
                },
              ],
            }),
          ),
        );
      await shifts(0);
      await open(page, w, h);
      await expect(page.getByText(c.allClear)).toBeVisible();
      await expect(greenDots(page)).toHaveCount(2);
      await shifts(1);
      await page.getByRole("button", { name: c.refresh }).first().click();
      await expect(row(page, c.source.stale.title)).toContainText(c.staleWhy(15));
      await expect(greenDots(page)).toHaveCount(1);
      await shot(page, `rtv27-stuck-shift-${w}-${appLocale}`);
    });
  }

  test("with one store selected, a whole-business count says how to see every record", async ({
    page,
    appLocale,
  }) => {
    const c = todayCopy(appLocale);
    await mockToday(page, ctx("owner"));
    await mockNothingFound(page);
    const repair = saleSync("degraded", "needs_repair");
    repair.saleSync.facts = {
      undeliveredCount: 0,
      oldestUndeliveredAgeSeconds: null,
      needsRepairCount: 3,
    };
    await setStatus(page, repair);
    await open(page, 1440, 900);
    await page.getByRole("button", { name: "Maadi" }).first().click();
    await expect(page.getByRole("heading", { level: 2, name: c.latestReceipts })).toBeVisible();
    await row(page, c.signal.needs_repair.title).getByRole("link").click();
    const action = page.locator(".d-today-panel .d-insp__a");
    await expect(action).toContainText(c.widenHint);
    await expect(action.getByRole("link")).toHaveAttribute("href", "/next/books/repair");
    await shot(page, `rtv27-repair-one-store-${appLocale}`);
    // The ERPNext screen does not follow the selected store, so the hint would be untrue there.
    await setStatus(page, erpConnector("down", "heartbeat_stale"));
    await page.getByRole("button", { name: c.refresh }).first().click();
    await row(page, c.signal.heartbeat_stale.title).getByRole("link").click();
    await expect(action.getByRole("link")).toHaveAttribute("href", "/erp-connection");
    await expect(action).not.toContainText(c.widenHint);
  });

  test("a tenant with no ERPNext is still all clear", async ({ page, appLocale }) => {
    const c = todayCopy(appLocale);
    await mockToday(page, ctx("owner"));
    await mockNothingFound(page);
    await setStatus(page, erpConnector("unknown", "not_configured"));
    await open(page, 1440, 900);
    await expect(page.getByText(c.allClear)).toBeVisible();
    await expect(greenDots(page)).toHaveCount(2);
  });

  test("a store manager never asks for the system status", async ({ page, appLocale }) => {
    const c = todayCopy(appLocale);
    const calls = await mockToday(page, ctx("store_manager"));
    await mockNothingFound(page);
    await setStatus(page, erpConnector("down", "heartbeat_stale"));
    await open(page, 1440, 900);
    await expect(page.getByText(c.allClear)).toBeVisible();
    expect(calls.some((x) => x.url.includes("/system-status"))).toBe(false);
  });
});

test.describe("VNext Today: running out soon (RTV-39)", () => {
  const SHOTS = process.env.TRUTH_SHOTS_DIR;
  const row = (page: Page, title: string) =>
    page.locator(".d-today-row").filter({ hasText: title }).first();
  const shot = async (page: Page, name: string) => {
    if (SHOTS) {
      await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
    }
  };

  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    test(`counts what runs out within a week and opens Reorder at 7 days, ${w}px`, async ({
      page,
      appLocale,
    }) => {
      const c = todayCopy(appLocale);
      const calls = await mockToday(page, ctx("owner"));
      await mockNothingFound(page);
      await setReorder(page, [...SHORT, ...FINE]);
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/next");
      const item = row(page, c.source.runout.title);
      await expect(item.locator(".n")).toContainText("2");
      await expect(item.locator(".n")).not.toContainText("+");
      await expect(page.getByText(c.allClear)).toHaveCount(0);
      await expect(page.getByText(c.stockNote)).toBeVisible();
      await shot(page, `rtv39-row-${w}-${appLocale}`);
      await item.getByRole("link").click();
      const panel = page.locator(".d-today-panel");
      await expect(panel).toContainText("Basmati rice 5 kg");
      await expect(panel).toContainText(c.noneLeft);
      await expect(panel).toContainText(c.daysLeft("2.5"));
      await expect(panel).not.toContainText("Product coming");
      await expect(panel.locator(".d-insp__a").getByRole("link")).toHaveAttribute(
        "href",
        "/next/stock/reorder?cover=7",
      );
      await expectNoAxeViolations(page, `today runout ${w} ${appLocale}`);
      await shot(page, `rtv39-panel-${w}-${appLocale}`);
      // RTV-54: "Why?" opens over the panel, and Escape closes only what was opened last.
      const t = tFor(appLocale);
      await mockStockWhy(page, SHORT[0]);
      const why = panel.getByRole("button", { name: /Basmati rice 5 kg/ });
      await why.click();
      const explained = page.getByRole("dialog", { name: t("stockWhy.title") });
      await expect(explained).toContainText(t("stockWhy.trusted.title"));
      await expectNoAxeViolations(page, `today why ${w} ${appLocale}`);
      await page.keyboard.press("Escape");
      await expect(explained).toHaveCount(0);
      await expect(why).toBeFocused();
      await expect(panel).toBeVisible();
      expect(calls.filter((x) => x.method !== "GET")).toEqual([]);
    });
  }

  test("nothing found still says it rests on recorded stock", async ({ page, appLocale }) => {
    const c = todayCopy(appLocale);
    await mockToday(page, ctx("owner"));
    await mockNothingFound(page);
    await page.goto("/next");
    await expect(page.getByText(c.allClear)).toBeVisible();
    await expect(page.getByText(c.stockNote)).toBeVisible();
    await expectNoAxeViolations(page, `today stock note ${appLocale}`);
    await shot(page, `rtv39-clear-${appLocale}`);
  });

  test("unknown stock is never all clear; no stock records at all is", async ({
    page,
    appLocale,
  }) => {
    const c = todayCopy(appLocale);
    await mockToday(page, ctx("owner"));
    await mockNothingFound(page);
    const none = { coverState: "unknown", daysOfCover: null, suggestedQuantity: null };
    await setReorder(page, [
      ...FINE,
      reorderRow("neg", S1, { ...none, sellableOnHand: "-3.0000" }),
    ]);
    await page.goto("/next");
    await expect(row(page, c.unproven.runout?.title ?? "")).toContainText(c.noFigure);
    await expect(page.getByText(c.allClear)).toHaveCount(0);
    await shot(page, `rtv39-unknown-${appLocale}`);
    // RTV-61: a figure the server does not trust is not all clear either.
    await setReorder(page, [
      ...FINE,
      reorderRow("uncounted", S1, {
        ...none,
        trust: {
          state: "not_trusted",
          reason: "never_counted",
          salesLowerStock: true,
          lastCountedAt: null,
        },
      }),
    ]);
    await page.getByRole("button", { name: c.refresh }).first().click();
    await expect(row(page, c.unproven.runout?.title ?? "")).toContainText(c.noFigure);
    await expect(page.getByText(c.allClear)).toHaveCount(0);
    await setReorder(page, [reorderRow("nil", S1, { ...none, sellableOnHand: null })]);
    await page.getByRole("button", { name: c.refresh }).first().click();
    await expect(page.getByText(c.allClear)).toBeVisible();
  });

  test("no store mapped to an ERPNext warehouse is all clear; one of two is not", async ({
    page,
    appLocale,
  }) => {
    const c = todayCopy(appLocale);
    await mockToday(page, ctx("owner"));
    await mockNothingFound(page);
    const store = (storeId: string, status: string) => ({
      storeId,
      storeName: storeId,
      negativeItemCount: 0,
      snapshot: { status },
    });
    const setStock = (b: string) =>
      page.route("**/api/v1/catalog/erpnext-reconciliation/negative-on-hand/stores**", (r) =>
        r.fulfill(
          json({ items: [store(S1, "no_warehouse_mapping"), store(S2, b)], nextCursor: null }),
        ),
      );
    await setStock("no_warehouse_mapping");
    await page.goto("/next");
    await expect(page.getByText(c.allClear)).toBeVisible();
    await setStock("fresh");
    await page.getByRole("button", { name: c.refresh }).first().click();
    await expect(row(page, c.source.stockdiff.title)).toContainText(c.noFigure);
    await expect(page.getByText(c.allClear)).toHaveCount(0);
  });
});

/**
 * RTV-67 the morning summary: closed on Today, asked by a press only, one part failing beside four
 * answers, at desktop and phone width, by keyboard, axe in light and dark. `RTV67_SHOTS_DIR` writes
 * 2x screenshots.
 */
test.describe("VNext Today: the morning summary (RTV-67)", () => {
  const SHOTS = process.env.RTV67_SHOTS_DIR;
  test.use({ deviceScaleFactor: SHOTS ? 2 : 1 });
  const ASKS = {
    sales: answerBody(),
    shift: shiftAnswerBody(),
    ops: null,
    stock: stockAnswerBody(),
    catalog: catalogAnswerBody(),
  } as const;

  async function mockAsks(page: Page, available: boolean) {
    const features = Object.keys(ASKS).map((name) => ({
      featureId: `ai.manager_${name}.ask_explain`,
      availability: available ? "available" : "unavailable",
    }));
    await page.route("**/api/v1/tenants/*/ai/entitlements", (r) => r.fulfill(json({ features })));
    for (const [name, body] of Object.entries(ASKS)) {
      await page.route(`**/api/v1/ai/manager-${name}/explain`, (r) =>
        r.fulfill(body === null ? { status: 503, body: "" } : json(body)),
      );
    }
  }

  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    test(`by keyboard: asked on a press, ${w}px`, async ({ page, appLocale }) => {
      const t = tFor(appLocale);
      const calls = await mockToday(page, ctx("owner"));
      await mockAsks(page, true);
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/next");
      const line = page.locator("summary", { hasText: t("briefing.title") });
      await expect(line).toBeVisible();
      await line.focus();
      await page.keyboard.press("Enter");
      const button = page.getByRole("button", { name: t("briefing.check") });
      await expect(button).toBeVisible();
      const asked = () => calls.filter((c) => c.url.includes("/explain")).length;
      expect(asked()).toBe(0);
      await button.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByText(t("briefing.announce.partial"))).toBeVisible();
      expect(asked()).toBe(5);
      await expect(page.getByText(t("briefing.status.answered"), { exact: true })).toHaveCount(4);
      await expect(page.getByText(t("briefing.status.couldNotCheck"), { exact: true })).toHaveCount(
        1,
      );
      await expect(page.getByRole("button", { name: t("aiManagerOps.retry") })).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      if (SHOTS) {
        await page
          .locator(".ams-disclosure")
          .screenshot({ path: `${SHOTS}/briefing-${w}-${appLocale}.png` });
      }
      await expectNoAxeViolations(page, `summary ${w} light`);
      // Both themes from the page's own setting: a flag flipped on the element alone leaves the new
      // Console's own tokens light.
      await page.addInitScript(() => {
        window.localStorage.setItem("rt.theme.v1:last", "dark");
        window.localStorage.setItem("rt.theme.v1:user:u1", "dark");
      });
      await page.reload();
      await line.click();
      await button.click();
      await expect(page.getByText(t("briefing.announce.partial"))).toBeVisible();
      await expectNoAxeViolations(page, `summary ${w} dark`);
    });
  }

  test("nothing on Today while no Ask is switched on", async ({ page, appLocale }) => {
    const t = tFor(appLocale);
    await mockToday(page, ctx("owner"));
    await mockAsks(page, false);
    const read = page.waitForResponse("**/ai/entitlements");
    await page.goto("/next");
    await read;
    await expect(page.locator("#d-today-trend")).toBeVisible();
    await expect(page.locator("summary", { hasText: t("briefing.title") })).toHaveCount(0);
    await expect(page.locator(".d-today-body > .d-sales-ask")).toBeHidden();
  });
});
