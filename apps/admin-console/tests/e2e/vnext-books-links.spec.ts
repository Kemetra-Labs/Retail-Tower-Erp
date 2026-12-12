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
  // RT-1805: an item link names its product (one catalog read per product shown).
  await page.route(new RegExp(`/api/v1/catalog/products/${PRODUCT_A}$`), (r) =>
    r.fulfill(json({ summary: { productId: PRODUCT_A, name: "Cola 330" } })),
  );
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
    // RT-1805: the product reads by its name first, its id after it.
    await expect(page.locator("tr", { hasText: "ITEM-COLA-330" })).toContainText("Cola 330");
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
    // A pointer click: the table's sticky header sits at the top of its own scroll region.
    await page.locator(`a[href="/next/books/reconcile/${RUN_A}"]`).click();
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

/**
 * RT-1789 (Books W2): the link writes in the real shell. Suggest a link (the product from the
 * picker), then confirm it with the version on screen; link a warehouse for a store with none; Back
 * closes a Sheet; the Sheets and a confirm are 44px at 390 and axe-clean in light and dark.
 */
async function mockWrites(page: Page) {
  const calls = await mockLinks(page);
  const posts: { url: string; body: unknown }[] = [];
  const answer = (r: Parameters<Parameters<Page["route"]>[1]>[0], body: unknown) => {
    posts.push({ url: r.request().url(), body: r.request().postDataJSON() });
    return r.fulfill(json(body));
  };
  // Only the stray store's returns warehouse is linked: the caller's store can get one.
  await page.route(/\/api\/v1\/catalog\/erpnext-warehouse-mappings(\?.*)?$/, (r) =>
    r.request().method() === "POST"
      ? answer(r, {
          id: "w3",
          store_id: STORE,
          purpose: "stock",
          erpnext_warehouse_ref: "x",
          ...stamp,
        })
      : r.fulfill(
          json({
            items: [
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
    r.fulfill(json({ mapping: null })),
  );
  await page.route(/\/api\/v1\/catalog\/erpnext-item-mappings\/[^/]+\/confirm$/, (r) =>
    answer(r, { id: "0190f000-0000-7000-8000-0000000000f1", state: "confirmed", ...stamp }),
  );
  await page.route(/\/api\/v1\/catalog\/erpnext-item-mappings$/, async (r) => {
    if (r.request().method() !== "POST") return r.fallback();
    return answer(r, { id: "new", state: "suggested", ...stamp });
  });
  await page.route(/\/api\/v1\/catalog\/products(\?.*)?$/, (r) =>
    r.fulfill(
      json({
        items: [
          { productId: PRODUCT_A, name: "Cola 330", primarySku: "COLA-330", trackingMode: "none" },
        ],
        nextCursor: null,
      }),
    ),
  );
  return { calls, posts };
}

async function openItemSheet(page: Page) {
  await page.goto("/next/books/links");
  await page.locator("#d-books-link-item").click();
  await expect(page).toHaveURL(/panel=link-item/);
  return page.getByRole("dialog");
}

test.describe("VNext Books: Links writes (W2)", () => {
  test("suggest a link from the picker, then confirm it with the version on screen", async ({
    page,
  }) => {
    const { posts } = await mockWrites(page);
    const sheet = await openItemSheet(page);
    await sheet.locator("input[type=search]").fill("cola");
    await sheet.locator("input[type=search]").press("Enter");
    await sheet.locator(".d-find-results button").first().click();
    await sheet.locator("input[data-books-ref]").fill(" ITEM-COLA-330 ");
    await sheet.locator("button[type=submit]").click();
    await expect(sheet.locator("[data-books-sheet-close]")).toBeFocused();
    expect(posts).toEqual([
      {
        url: expect.stringMatching(/erpnext-item-mappings$/),
        body: { tenant_product_id: PRODUCT_A, erpnext_item_ref: "ITEM-COLA-330" },
      },
    ]);
    await sheet.locator("[data-books-sheet-close]").click();
    await expect(page).not.toHaveURL(/panel=/);

    const row = page.locator("tr", { hasText: "ITEM-COLA-330" });
    await row.locator("button").first().click();
    const ask = page.getByRole("alertdialog");
    await expect(ask).toContainText("ITEM-COLA-330");
    await ask.locator(".d-btn--primary").click();
    await expect(ask.locator("[data-cancel]")).toBeFocused();
    expect(posts[1]).toEqual({
      url: expect.stringMatching(/erpnext-item-mappings\/[^/]+\/confirm$/),
      body: { version: 3 },
    });
  });

  test("link a warehouse for the store with none; Back closes the Sheet", async ({ page }) => {
    const { posts } = await mockWrites(page);
    await page.goto("/next/books/links");
    await page.locator("#d-books-link-store").click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.locator("select option")).toHaveCount(2);
    await page.goBack();
    await expect(sheet).toBeHidden();
    await expect(page).not.toHaveURL(/panel=/);
    await page.locator("#d-books-link-store").click();
    await sheet.locator("select").selectOption(STORE);
    await sheet.locator("input[data-books-ref]").fill("Maadi Stores - NS");
    await sheet.locator("button[type=submit]").click();
    await expect(sheet.locator("[data-books-sheet-close]")).toBeVisible();
    expect(posts).toEqual([
      {
        url: expect.stringMatching(/erpnext-warehouse-mappings$/),
        body: { store_id: STORE, erpnext_warehouse_ref: "Maadi Stores - NS" },
      },
    ]);
  });

  test("the Sheets and a confirm: 44px and no sideways scroll at 390, axe light and dark", async ({
    page,
    appLocale,
  }) => {
    await mockWrites(page);
    const small = () =>
      page.evaluate(() =>
        [
          ...document.querySelectorAll<HTMLElement>(
            "[role=dialog] button, [role=dialog] input, [role=dialog] select, [role=alertdialog] button",
          ),
        ]
          .filter((el) => el.offsetParent !== null)
          .filter((el) => el.getBoundingClientRect().height < 44)
          .map((el) => `${el.tagName} ${el.className} ${el.textContent?.trim().slice(0, 30)}`),
      );
    const over = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
    for (const theme of ["light", "dark"] as const) {
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      await page.setViewportSize({ width: 390, height: 844 });
      for (const opener of ["#d-books-link-item", "#d-books-link-store", "#d-books-link-transit"]) {
        await page.goto("/next/books/links");
        await page.locator(opener).click();
        await expect(page.getByRole("dialog")).toBeVisible();
        expect(await small(), opener).toEqual([]);
        expect(await over(), opener).toBeLessThanOrEqual(0);
        await expectNoAxeViolations(page, `books ${opener} ${theme} ${appLocale}`);
      }
      await page.goto("/next/books/links");
      await page.locator("tr", { hasText: "ITEM-COLA-330" }).locator("button").last().click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      expect(await small(), "retire").toEqual([]);
      await expectNoAxeViolations(page, `books retire ${theme} ${appLocale}`);
    }
  });
});

async function mockReconWrites(page: Page) {
  await mockLinks(page);
  const posts: { url: string; key: string | null; body: unknown }[] = [];
  const keep = (r: Parameters<Parameters<Page["route"]>[1]>[0]) =>
    posts.push({
      url: r.request().url(),
      key: r.request().headers()["idempotency-key"] ?? null,
      body: r.request().postDataJSON(),
    });
  await page.route(/\/api\/v1\/catalog\/erpnext-product-reconciliation\/runs$/, (r) => {
    if (r.request().method() !== "POST") return r.fallback();
    keep(r);
    return r.fulfill(json(run({ status: "running", finishedAt: null, summary: null }), 201));
  });
  await page.route(/\/api\/v1\/catalog\/erpnext-product-reconciliation\/repairs$/, (r) => {
    keep(r);
    return r.fulfill(
      json(
        {
          targetKind: "backlog_item",
          targetRef: PRODUCT_A,
          repairKind: "suggest_confirm",
          outcome: "mapped",
          resolvedItemMapId: "0190f000-0000-7000-8000-0000000000c2",
          recordedAt: "2026-10-19T08:05:00Z",
        },
        201,
      ),
    );
  });
  return posts;
}

test.describe("VNext Books: Reconcile writes (W3)", () => {
  test("start a run, then map a backlog product to an item, each with its own key", async ({
    page,
  }) => {
    const posts = await mockReconWrites(page);
    await page.goto("/next/books/reconcile");
    await page.locator("#d-books-start-run").click();
    const ask = page.getByRole("alertdialog");
    await ask.locator(".d-btn--primary").click();
    await expect(ask.locator("[data-cancel]")).toBeFocused();
    await ask.locator("[data-cancel]").click();
    await expect(page.locator("#d-books-start-run")).toBeFocused();

    await page.locator(`#d-books-rp-${PRODUCT_A}`).click();
    await expect(page).toHaveURL(/panel=link-product/);
    const sheet = page.getByRole("dialog");
    await sheet.locator("input[data-books-ref]").fill(" ITEM-COLA-330 ");
    await sheet.locator("button[type=submit]").click();
    await expect(sheet.locator("[data-books-sheet-close]")).toBeFocused();
    expect(posts).toHaveLength(2);
    expect(posts[0]?.url).toMatch(/reconciliation\/runs$/);
    expect(posts[1]).toMatchObject({
      url: expect.stringMatching(/reconciliation\/repairs$/),
      body: {
        repairKind: "suggest_confirm",
        tenantProductId: PRODUCT_A,
        erpnextItemRef: "ITEM-COLA-330",
      },
    });
    expect(posts[0]?.key).toBeTruthy();
    expect(posts[1]?.key).toBeTruthy();
    expect(posts[0]?.key).not.toBe(posts[1]?.key);
    await sheet.locator("[data-books-sheet-close]").click();
    await expect(page).not.toHaveURL(/panel=/);
  });

  test("the Sheet: Escape and Back close it; Back while a repair is in flight keeps it", async ({
    page,
  }) => {
    const posts = await mockReconWrites(page);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    await page.route(/\/api\/v1\/catalog\/erpnext-product-reconciliation\/repairs$/, async (r) => {
      await gate;
      return r.fallback();
    });
    await page.goto("/next/books/reconcile");
    const opener = page.locator(`#d-books-rp-${PRODUCT_A}`);
    const sheet = page.getByRole("dialog");
    await opener.click();
    await expect(sheet).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(page).not.toHaveURL(/panel=/);
    await expect(opener).toBeFocused();
    await opener.click();
    await page.goBack();
    await expect(sheet).toBeHidden();
    await opener.click();
    await sheet.locator("input[data-books-ref]").fill("ITEM-COLA-330");
    await sheet.locator("button[type=submit]").click();
    await page.goBack();
    await expect(sheet).toBeVisible();
    release();
    await expect(sheet.locator("[data-books-sheet-close]")).toBeFocused();
    expect(posts).toHaveLength(1);
  });

  test("the Sheet and the dialogs: 44px and no sideways scroll at 390, axe light and dark", async ({
    page,
    appLocale,
  }) => {
    await mockReconWrites(page);
    const small = () =>
      page.evaluate(() =>
        [
          ...document.querySelectorAll<HTMLElement>(
            "[role=dialog] button, [role=dialog] input, [role=alertdialog] button",
          ),
        ]
          .filter((el) => el.offsetParent !== null)
          .filter((el) => el.getBoundingClientRect().height < 44)
          .map((el) => `${el.tagName} ${el.className} ${el.textContent?.trim().slice(0, 30)}`),
      );
    const over = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
    for (const theme of ["light", "dark"] as const) {
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      await page.setViewportSize({ width: 390, height: 844 });
      for (const [path, opener, role] of [
        ["reconcile", "#d-books-start-run", "alertdialog"],
        ["reconcile", `#d-books-rp-${PRODUCT_A}`, "dialog"],
        [`reconcile/${RUN_A}`, "#d-books-rp-0190f000-0000-7000-8000-0000000000e2", "alertdialog"],
      ] as const) {
        await page.goto(`/next/books/${path}`);
        await page.locator(opener).click();
        await expect(page.getByRole(role)).toBeVisible();
        expect(await small(), opener).toEqual([]);
        expect(await over(), opener).toBeLessThanOrEqual(0);
        await expectNoAxeViolations(page, `books ${opener} ${theme} ${appLocale}`);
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
