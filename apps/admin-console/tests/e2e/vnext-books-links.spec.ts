import { booksCopyFor } from "../../src/next/books/copy";
import {
  PRODUCT_A,
  RUN_A,
  backlogItem,
  result,
  run,
  suggestionItem,
} from "../unit/product-recon-fixtures";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1787 (Books B2): the Links and Reconcile views and a run's results page in the real shell
 * (owner preview), against a mocked Backend-Core. GET only; the three link sections; a backlog line
 * without a suggestion version links to Links; a run opens its results page; a malformed run id
 * reads "not available" and is never sent; no sideways scroll; 44px at 390; axe in light and dark.
 * When `BOOKS_SHOTS_DIR` is set the review matrix (1440/1280/1024/768/390, light and dark) is written
 * there (D8-A previews).
 */
const SHOTS = process.env.BOOKS_SHOTS_DIR;
const STRAY = "0190f000-0000-7000-8000-0000000000a9";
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
const stamp = {
  version: 2,
  set_by: null,
  set_at: "2026-10-18T09:00:00Z",
  retired_at: null,
  created_at: "2026-10-18T09:00:00Z",
  updated_at: "2026-10-18T09:00:00Z",
};

async function mockLinks(page: Page) {
  const calls: { method: string; url: string }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/")) calls.push({ method: r.method(), url: r.url() });
  });
  await mockRealisticApi(page, ctx);
  await page.route(/\/api\/v1\/catalog\/erpnext-item-mappings(\?.*)?$/, (r) =>
    r.fulfill(
      json({
        items: [
          {
            id: "0190f000-0000-7000-8000-0000000000f1",
            tenant_product_id: PRODUCT_A,
            erpnext_item_ref: "ITEM-COLA-330",
            state: "suggested",
            suggestion_source: "barcode",
            version: 3,
            suggested_by: null,
            suggested_at: "2026-10-18T09:00:00Z",
            confirmed_by: null,
            confirmed_at: null,
            retired_at: null,
            created_at: "2026-10-18T09:00:00Z",
            updated_at: "2026-10-18T09:00:00Z",
          },
        ],
        nextCursor: null,
      }),
    ),
  );
  await page.route(/\/api\/v1\/catalog\/erpnext-warehouse-mappings(\?.*)?$/, (r) =>
    r.fulfill(
      json({
        items: [
          {
            id: "w1",
            store_id: STORE,
            purpose: "stock",
            erpnext_warehouse_ref: "Maadi Stores - NS",
            ...stamp,
          },
          {
            id: "w2",
            store_id: STRAY,
            purpose: "returns",
            erpnext_warehouse_ref: "Far Returns - NS",
            ...stamp,
          },
        ],
      }),
    ),
  );
  await page.route(/\/api\/v1\/catalog\/erpnext-transit-warehouse-mapping$/, (r) =>
    r.fulfill(
      json({ mapping: { id: "t1m", erpnext_warehouse_ref: "Goods In Transit - NS", ...stamp } }),
    ),
  );
  await page.route(/\/api\/v1\/catalog\/erpnext-product-reconciliation\/backlog(\?.*)?$/, (r) =>
    r.fulfill(
      json({
        items: [
          backlogItem(),
          suggestionItem(),
          {
            ...suggestionItem(),
            tenantProductId: "0190f000-0000-7000-8000-0000000000b3",
            suggestionMappingVersion: null,
          },
        ],
        nextCursor: null,
      }),
    ),
  );
  await page.route(/\/api\/v1\/catalog\/erpnext-product-reconciliation\/runs(\?.*)?$/, (r) =>
    r.fulfill(
      json({
        items: [
          run(),
          run({
            id: "0190f000-0000-7000-8000-0000000000d2",
            status: "running",
            erpnextViewStatus: "partial",
            finishedAt: null,
            summary: null,
          }),
        ],
        nextCursor: null,
      }),
    ),
  );
  await page.route(
    /\/api\/v1\/catalog\/erpnext-product-reconciliation\/runs\/[^/]+\/results/,
    (r) =>
      r.request().url().includes(RUN_A)
        ? r.fulfill(
            json({
              items: [
                result(),
                result({
                  id: "0190f000-0000-7000-8000-0000000000e2",
                  mismatchClass: "attribute_drift",
                  erpnextItemRef: "ITEM-TEA-100",
                  detail: { erpnext_name: "Tea 100g", dp2_name: "Tea" },
                  mappingId: "0190f000-0000-7000-8000-0000000000c3",
                  mappingVersion: 4,
                }),
              ],
              nextCursor: null,
            }),
          )
        : r.fulfill(json({ error: { code: "not_found", message: "x", request_id: "r" } }, 404)),
  );
  return calls;
}

test.describe("VNext Books: Links and Reconcile (B2)", () => {
  test("Links, Reconcile and a run's results load on their own reads, GET only", async ({
    page,
    appLocale,
  }) => {
    const c = booksCopyFor(appLocale);
    const calls = await mockLinks(page);
    await page.goto("/next/books");
    const tabs = page.getByRole("navigation", { name: c.views });
    await tabs.getByRole("link", { name: c.tLinks, exact: true }).click();
    await expect(page).toHaveURL(/\/next\/books\/links/);
    await expect(page.getByText("ITEM-COLA-330")).toBeVisible();
    await expect(page.getByText("Maadi Stores - NS")).toBeVisible();
    await expect(page.getByText("Goods In Transit - NS")).toBeVisible();
    // A warehouse link for a store outside the caller's list names it unknown, with its id.
    const stray = page.locator("tr", { hasText: "Far Returns - NS" });
    await expect(stray).toContainText(c.unknownStore);
    await expect(stray).toContainText(STRAY);

    await tabs.getByRole("link", { name: c.tReconcile, exact: true }).click();
    await expect(page).toHaveURL(/\/next\/books\/reconcile$/);
    await expect(page.getByRole("link", { name: c.needsVersion })).toHaveAttribute(
      "href",
      "/next/books/links?state=suggested",
    );
    // Open by keyboard: the sticky table header can sit over the first row after a scroll.
    await page.locator(`a[href="/next/books/reconcile/${RUN_A}"]`).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/next/books/reconcile/${RUN_A}`));
    await expect(page.getByText("ITEM-TEA-100")).toBeVisible();

    await page.goto("/next/books/reconcile/not-a-run");
    await expect(page.locator("#d-main")).toContainText(c.notAvailable);
    expect(calls.some((x) => x.url.includes("not-a-run"))).toBe(false);
    expect(calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"))).toEqual([]);
  });

  test("no sideways scroll at 1440, 1024 and 390; every control is 44px at 390", async ({
    page,
  }) => {
    await mockLinks(page);
    const paths = ["links", "reconcile", `reconcile/${RUN_A}`];
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of paths) {
        await page.goto(`/next/books/${path}`);
        await page.waitForLoadState("networkidle");
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(over, `${path} at ${w}px`).toBeLessThanOrEqual(0);
        if (w !== 390) continue;
        const small = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>("#d-main a, #d-main button, #d-main select")]
            .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
            .filter((el) => el.getBoundingClientRect().height < 44)
            .map((el) => `${el.tagName} ${el.className} ${el.textContent?.trim().slice(0, 30)}`),
        );
        expect(small, path).toEqual([]);
      }
    }
  });

  test("axe finds nothing, light and dark", async ({ page, appLocale }) => {
    await mockLinks(page);
    for (const theme of ["light", "dark"] as const) {
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const path of ["links", "reconcile", `reconcile/${RUN_A}`]) {
        await page.goto(`/next/books/${path}`);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `books ${path} ${theme} ${appLocale}`);
      }
    }
  });
});

test("review screenshots: Links, Reconcile and a run at 1440, 1280, 1024, 768 and 390", async ({
  page,
  appLocale,
}) => {
  test.skip(!SHOTS, "BOOKS_SHOTS_DIR not set");
  test.setTimeout(240_000);
  await mockLinks(page);
  for (const theme of ["light", "dark"] as const) {
    await page.addInitScript((t) => {
      window.localStorage.setItem("rt.theme.v1:last", t);
      window.localStorage.setItem("rt.theme.v1:user:u1", t);
    }, theme);
    for (const [w, h] of [
      [1440, 900],
      [1280, 800],
      [1024, 768],
      [768, 1024],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const [name, path] of [
        ["links", "links"],
        ["reconcile", "reconcile"],
        ["run", `reconcile/${RUN_A}`],
      ] as const) {
        await page.goto(`/next/books/${path}`);
        await page.waitForLoadState("networkidle");
        await page.screenshot({
          path: `${SHOTS}/books-${name}-${w}-${theme}-${appLocale}.png`,
          fullPage: true,
        });
      }
    }
  }
});
