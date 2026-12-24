import { tFor } from "../../src/i18n/react";
import { stockCopyFor } from "../../src/next/stock/copy";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi, store } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";
import { sideways, smallTargets } from "./vnext-write-checks";

/**
 * RTV-143 Stock › Not selling in the real shell (owner), against a mocked Backend-Core with invented
 * names: the list with one suggestion per row, the store that was not judged, expired and
 * near-expiry batches, "Prepare an offer" filling the new-offer form, "Write off" opening the form
 * with the batch, no write anywhere, no sideways scroll at 1440 and 390, 44px targets at 390 and axe
 * in light. When `NOT_SELLING_SHOTS_DIR` is set the review screenshots are written there.
 */
const SHOTS = process.env.NOT_SELLING_SHOTS_DIR;
const OTHER_STORE = "0190f000-0000-7000-8000-0000000005a2";
const P = (n: number) => `0190f000-0000-7000-8000-00000000cf0${n}`;
const BATCH = "0190f000-0000-7000-8000-00000000cfb1";

const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const ctx = {
  user: {
    id: "u1",
    email: "salma@example.test",
    display_name: "Salma Nabil",
    is_platform_admin: false,
  },
  active_tenant: { id: "t1", name: "Delta Grocers" },
  active_store: null,
  active_role_code: "owner",
  memberships: [
    {
      tenant_id: "t1",
      tenant_name: "Delta Grocers",
      role_code: "owner",
      store_access_kind: "all",
    },
  ],
};
const WINDOW = { from: "2026-10-24", to: "2026-12-23" };
const trust = (reason: string | null) => ({
  state: reason === null ? "trusted" : "not_trusted",
  reason,
  salesLowerStock: true,
  lastCountedAt: null,
});
const base = {
  storeId: STORE,
  storeName: "Nile Corner",
  storeStatus: "active",
  catalogStatus: "active",
  trackingMode: "none",
  stockingUnit: "pcs",
  salesState: "no_sale",
  unitsSold: "0.0000",
  soldLines: 0,
  unitMismatchLines: 0,
  window: WINDOW,
  lastArrival: { at: "2026-09-02T09:00:00Z", source: "supplier" },
  askedButUnavailable: { events: 0, quantityRequested: 0 },
  trust: trust(null),
};
const ROWS = [
  { ...base, productId: P(1), productName: "Rose Water 250ml", sellableOnHand: "18.0000" },
  {
    ...base,
    productId: P(2),
    productName: "جبنة بيضاء 500 جم",
    sellableOnHand: "7.0000",
    stockingUnit: "علبة",
    lastArrival: null,
    trust: trust("never_counted"),
  },
  {
    ...base,
    productId: P(3),
    productName: "Fig Jam 340g",
    sellableOnHand: "24.0000",
    lastArrival: { at: "2026-08-18T12:00:00Z", source: "transfer" },
    askedButUnavailable: { events: 3, quantityRequested: 4 },
  },
  {
    ...base,
    productId: P(4),
    productName: "Hibiscus Tea 200g",
    catalogStatus: "retired",
    sellableOnHand: "5.0000",
    salesState: "cannot_tell",
    unitsSold: "-1.0000",
    unitMismatchLines: 2,
    trust: trust("sale_held_back"),
  },
  {
    ...base,
    productId: P(7),
    productName: "Olive Oil 500ml",
    sellableOnHand: "12.0000",
    soldLines: 2,
  },
];
const finding = (over: Record<string, unknown>) => ({
  severity: "warning",
  identityKind: "batch",
  storeId: STORE,
  storeBusinessDate: "2026-12-23",
  stockingUnit: "pcs",
  ...over,
});
const FINDINGS = [
  finding({
    kind: "expiring_lot",
    trackingIdentityId: BATCH,
    tenantProductRef: P(5),
    identityCode: "LOT-2231",
    expiryDate: "2027-01-04",
    sellableQuantity: "30.0000",
  }),
  finding({
    kind: "expired_lot_sellable",
    severity: "critical",
    trackingIdentityId: "0190f000-0000-7000-8000-00000000cfb2",
    tenantProductRef: P(6),
    identityCode: "LOT-1987",
    expiryDate: "2026-12-20",
    sellableQuantity: "4.0000",
  }),
];
const NAMES: Record<string, string> = {
  [P(1)]: "Rose Water 250ml",
  [P(5)]: "Yoghurt 1kg",
  [P(6)]: "لبن كامل الدسم 1 لتر",
};

async function mockNotSelling(page: Page) {
  const calls: { method: string; url: string }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/")) calls.push({ method: r.method(), url: r.url() });
  });
  await mockRealisticApi(page, ctx);
  await page.route("**/api/inventory/v1/**", (r) =>
    r.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.route("**/api/v1/stores", (r) => r.fulfill(json([{ ...store, name: "Nile Corner" }])));
  await page.route(/\/api\/v1\/inventory\/not-selling(\?|$)/, (r) =>
    r.fulfill(
      json({
        rows: ROWS,
        nextCursor: null,
        asOf: "2026-12-23T08:30:00Z",
        windowDays: 60,
        window: WINDOW,
        completeness: "received_only",
        gaps: ["terminals_may_hold_unsent_sales"],
        salesLowerStock: true,
        storesNotEvaluated: [
          { storeId: OTHER_STORE, storeName: "Garden Gate", reason: "no_sales_in_window" },
        ],
      }),
    ),
  );
  await page.route("**/api/v1/catalog/tracking-summary", (r) =>
    r.fulfill(json({ hasTrackedProducts: true })),
  );
  await page.route("**/api/inventory/v1/safety/findings", (r) =>
    r.fulfill(json({ findings: FINDINGS, generatedAt: "2026-12-23T08:30:00Z" })),
  );
  await page.route(/\/api\/v1\/catalog\/products\/[0-9a-f-]+$/, (r) => {
    const id = r.request().url().split("/").at(-1) ?? "";
    return r.fulfill(json({ summary: { productId: id, name: NAMES[id] ?? "Item" } }));
  });
  await page.route("**/api/v1/catalog/categories", (r) => r.fulfill(json({ items: [] })));
  await page.route("**/api/v1/catalog/brands**", (r) => r.fulfill(json({ items: [] })));
  return calls;
}

const writes = (calls: { method: string; url: string }[]) =>
  calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"));

async function light(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem("rt.theme.v1:last", "light");
    window.localStorage.setItem("rt.theme.v1:user:u1", "light");
  });
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-23T09:00:00Z"));
  await light(page);
});

test.describe("VNext Stock › Not selling: owner", () => {
  test.use({ deviceScaleFactor: SHOTS ? 2 : 1 });
  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    test(`list, batches and notes; fits and passes axe at ${w}px`, async ({ page, appLocale }) => {
      test.setTimeout(120_000);
      const t = tFor(appLocale);
      const c = stockCopyFor(appLocale);
      const calls = await mockNotSelling(page);
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/next/stock/not-selling");
      await expect(page.getByRole("link", { name: c.tNotSelling })).toBeVisible();
      await expect(page.getByText(t("notSelling.notes.received"))).toBeVisible();
      await expect(page.getByText(t("notSelling.stores.title"))).toBeVisible();
      await expect(page.getByRole("heading", { name: "Hibiscus Tea 200g" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Yoghurt 1kg" })).toBeVisible();
      await expect(page.getByText(t("notSelling.soldReturned"))).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect(
        calls.filter((x) => x.url.includes("/inventory/not-selling")).map((x) => x.method),
      ).toEqual(["GET"]);
      expect(writes(calls)).toEqual([]);
      expect(await sideways(page), `at ${w}px`).toBeLessThanOrEqual(0);
      if (w === 390) expect(await smallTargets(page), "targets at 390").toEqual([]);
      await expectNoAxeViolations(page, `not selling ${w} ${appLocale}`);
      if (SHOTS) {
        await page.screenshot({
          path: `${SHOTS}/not-selling-${w}-${appLocale}.png`,
          fullPage: true,
        });
      }
    });

    test(`Prepare an offer fills the new form and saves nothing, ${w}px`, async ({
      page,
      appLocale,
    }) => {
      test.setTimeout(120_000);
      const t = tFor(appLocale);
      const calls = await mockNotSelling(page);
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/next/stock/not-selling");
      await page
        .getByRole("button", {
          name: t("notSelling.offer.prepareFor", {
            product: "Rose Water 250ml",
            store: "Nile Corner",
          }),
        })
        .click();
      await expect(page).toHaveURL(/\/offers\/new$/);
      await expect(page.getByText(t("offers.seed.note"))).toBeVisible();
      await expect(page.getByText("Rose Water 250ml")).toBeVisible();
      await expect(page.getByRole("checkbox", { name: "Nile Corner" })).toBeChecked();
      expect(await sideways(page), `at ${w}px`).toBeLessThanOrEqual(0);
      if (SHOTS) {
        await page.screenshot({
          path: `${SHOTS}/offer-prefilled-${w}-${appLocale}.png`,
          fullPage: true,
        });
      }
      // Reload keeps what was handed over.
      page.on("dialog", (d) => void d.accept());
      await page.reload();
      await expect(page.getByRole("checkbox", { name: "Nile Corner" })).toBeChecked();
      // Back asks before the filled form is dropped.
      await page.goBack();
      await expect(page.getByRole("alertdialog")).toContainText(t("shell.leave.title"));
      await page.getByRole("button", { name: t("shell.leave.discard") }).click();
      await expect(page).toHaveURL(/\/next\/stock\/not-selling$/);
      expect(writes(calls)).toEqual([]);
    });
  }

  test("Write off opens the form with the batch's product", async ({ page, appLocale }) => {
    const t = tFor(appLocale);
    const calls = await mockNotSelling(page);
    await page.goto("/next/stock/not-selling");
    await page
      .getByRole("button", {
        name: t("notSelling.expiry.writeOffFor", { product: "Yoghurt 1kg", store: "Nile Corner" }),
      })
      .click();
    await expect(page).toHaveURL(/writeoffs\?panel=writeoff-new$/);
    await expect(page.getByRole("dialog").getByText("Yoghurt 1kg", { exact: true })).toBeVisible();
    expect(writes(calls)).toEqual([]);
  });
});
