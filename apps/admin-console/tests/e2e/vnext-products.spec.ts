import AxeBuilder from "@axe-core/playwright";
import { productsCopyFor } from "../../src/next/products/copy";
import { stockCopyFor } from "../../src/next/stock/copy";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1735: the VNext Products workspace (S1) in the real built shell (owner preview), against a mocked
 * Backend-Core. Catalog, inspector, product page and the Stock link; GET only and only console
 * catalog reads; no sideways scroll and 44px targets at 1440/1280/1024/768/390; axe in light, dark
 * and forced colours. When `PRODUCTS_SHOTS_DIR` is set the journeys also write review screenshots.
 * Store manager and store-limited tenant admin evidence is in tests/unit/vnext-products-page.test.tsx:
 * the preview itself is owner-only, so the real shell never renders it for them.
 */
const SHOTS = process.env.PRODUCTS_SHOTS_DIR;
const P1 = "0190f000-0000-7000-8000-0000000000a1";
const P2 = "0190f000-0000-7000-8000-0000000000a2";
const OTHER = "0190f000-0000-7000-8000-0000000005a2";
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const ctx = (activeStore: { id: string; name: string } | null) => ({
  user: {
    id: "u1",
    email: "amal@northstar.eg",
    display_name: "Amal Saleh",
    is_platform_admin: false,
  },
  active_tenant: { id: "t1", name: "Northstar Retail" },
  active_store: activeStore,
  active_role_code: "owner",
  memberships: [
    {
      tenant_id: "t1",
      tenant_name: "Northstar Retail",
      role_code: "owner",
      store_access_kind: "all",
    },
  ],
});
const money = (amount: string) => ({ amount, currencyCode: "EGP" });
const summary = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  productId: id,
  name,
  status: "active",
  categoryId: "0190f000-0000-7000-8000-0000000000c1",
  categoryName: "Pantry",
  brandId: "0190f000-0000-7000-8000-0000000000b1",
  brandName: "Nile Valley",
  primarySku: "OIL-1L",
  primaryBarcode: "0006221000011",
  defaultPrice: money("120.50"),
  taxCategory: "standard",
  trackingMode: "none",
  updatedAt: "2026-12-06T10:00:00Z",
  ...over,
});
const storeView = (price: string, active: boolean, override: boolean) => ({
  storeId: STORE,
  effectivePrice: money(price),
  effectiveActive: active,
  effectiveTaxCategory: "standard",
  hasOverride: override,
});

const LEVELS = {
  productId: P1,
  tenantLevel: { reorderLevel: "10", criticalLevel: "2", updatedAt: "2026-12-01T10:00:00Z" },
  storeLevels: [
    {
      storeId: STORE,
      reorderLevel: "5.0000",
      criticalLevel: null,
      updatedAt: "2026-12-01T10:00:00Z",
    },
  ],
};

async function mockProducts(page: Page, inStore: boolean, retired = false) {
  const calls: { method: string; url: string }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/")) calls.push({ method: r.method(), url: r.url() });
  });
  await mockRealisticApi(page, ctx(inStore ? { id: STORE, name: "Nasr City" } : null));
  await page.route("**/api/v1/catalog/products?**", (r) => {
    const store = new URL(r.request().url()).searchParams.get("store_id");
    const rows = [
      summary(P1, "Olive oil 1L", store ? { storeView: storeView("99.00", true, true) } : {}),
      summary(P2, "Basmati rice 5kg with a long descriptive name for wrapping", {
        status: retired ? "retired" : "inactive",
        primarySku: null,
        defaultPrice: null,
        ...(store ? { storeView: { ...storeView("0", false, false), effectivePrice: null } } : {}),
      }),
    ];
    return r.fulfill(json({ items: rows, nextCursor: "next-1" }));
  });
  await page.route(`**/api/v1/catalog/products/${P1}`, (r) =>
    r.fulfill(
      json({
        summary: summary(P1, "Olive oil 1L", retired ? { status: "retired" } : {}),
        description: "Extra virgin, cold pressed.",
        expiryRequired: true,
        sourceGlobalProductId: null,
        createdAt: "2026-11-01T10:00:00Z",
        identifiers: [
          {
            identifierType: "barcode",
            value: "0006221000011",
            storeId: null,
            sourceSystem: null,
            createdAt: "2026-11-01T10:00:00Z",
          },
          {
            identifierType: "plu",
            value: "0042",
            storeId: STORE,
            sourceSystem: null,
            createdAt: "2026-11-01T10:00:00Z",
          },
        ],
        storeOverrides: [
          {
            storeId: STORE,
            price: money("99.00"),
            isActive: null,
            taxCategory: null,
            updatedAt: "2026-11-02T10:00:00Z",
          },
          {
            storeId: OTHER,
            price: null,
            isActive: false,
            taxCategory: "reduced",
            updatedAt: "2026-11-02T10:00:00Z",
          },
        ],
      }),
    ),
  );
  await page.route(`**/api/v1/catalog/products/${P1}/tracking-profile`, (r) =>
    r.fulfill(
      json({
        product_id: P1,
        tracking_mode: "none",
        expiry_required: true,
        profile_locked: true,
      }),
    ),
  );
  // RT-1757: the page's stock levels (a tenant level and one store's).
  await page.route(`**/api/v1/catalog/products/${P1}/stock-levels`, (r) => r.fulfill(json(LEVELS)));
  await page.route("**/api/v1/catalog/categories", (r) =>
    r.fulfill(
      json({
        items: [
          {
            categoryId: "0190f000-0000-7000-8000-0000000000c1",
            name: "Pantry",
            description: null,
            updatedAt: "2026-11-01T10:00:00Z",
          },
        ],
      }),
    ),
  );
  await page.route("**/api/v1/catalog/brands", (r) =>
    r.fulfill(
      json({
        items: [
          {
            brandId: "0190f000-0000-7000-8000-0000000000b1",
            name: "Nile Valley",
            updatedAt: "2026-11-01T10:00:00Z",
          },
        ],
      }),
    ),
  );
  return calls;
}

const shot = async (page: Page, name: string, locale: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${locale}.png`, fullPage: true });
};
const apiCalls = (calls: { method: string; url: string }[]) =>
  calls.filter((x) => !x.url.includes("/context/") && !x.url.includes("/telemetry/"));

test.describe("VNext Products: owner", () => {
  test("Catalog, inspector and product page on console catalog reads, GET only", async ({
    page,
    appLocale,
  }) => {
    const c = productsCopyFor(appLocale);
    const calls = await mockProducts(page, false);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/next/products");
    await expect(page.getByRole("heading", { level: 1, name: c.title })).toBeVisible();
    await expect(page.getByText("Olive oil 1L")).toBeVisible();
    await expect(page.getByText(`${c.loaded(2)} · ${c.moreExist}`)).toBeVisible();
    await shot(page, "products-catalog", appLocale);
    const listCalls = apiCalls(calls).filter((x) => x.url.includes("/catalog/products?"));
    expect(listCalls).toHaveLength(1);
    const q = new URL(listCalls[0]?.url ?? "").searchParams;
    expect(q.get("status")).toBe("active");
    expect(q.get("limit")).toBe("50");
    expect(q.has("store_id")).toBe(false);

    const before = apiCalls(calls).length;
    await page.getByRole("link", { name: "Olive oil 1L" }).click();
    const insp = page.getByRole("complementary");
    await expect(insp).toBeVisible();
    await expect(insp.getByText("OIL-1L")).toBeVisible();
    expect(apiCalls(calls).length).toBe(before);
    await shot(page, "products-inspector", appLocale);

    await insp.getByRole("link", { name: c.openPage }).click();
    await expect(page).toHaveURL(new RegExp(`/next/products/product/${P1}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Olive oil 1L" })).toBeVisible();
    await expect(page.getByRole("button", { name: c.editProduct })).toBeVisible();
    await shot(page, "products-page", appLocale);
    expect(apiCalls(calls).filter((x) => x.url.endsWith(`/catalog/products/${P1}`))).toHaveLength(
      1,
    );
    // GET only, and the only catalog reads are the list, its two filter lists and the one detail.
    expect(apiCalls(calls).filter((x) => x.method !== "GET")).toEqual([]);
    expect(
      apiCalls(calls)
        .filter((x) => x.url.includes("/api/v1/catalog/"))
        // The shell's own nav signal (NextArea), read on every VNext page, not by this workspace.
        .filter((x) => !x.url.endsWith("/api/v1/catalog/tracking-summary"))
        .filter((x) => !/\/api\/v1\/catalog\/(products(\?|\/)|categories$|brands$)/.test(x.url)),
    ).toEqual([]);
  });

  test("a store in scope: the server's store values, the stock detail link", async ({
    page,
    appLocale,
  }) => {
    const c = productsCopyFor(appLocale);
    const calls = await mockProducts(page, true);
    await page.goto("/next/products");
    await expect(page.getByText("99.00 EGP")).toBeVisible();
    await expect(page.getByRole("columnheader", { name: c.availability })).toBeVisible();
    const list = apiCalls(calls).find((x) => x.url.includes("/catalog/products?"));
    expect(new URL(list?.url ?? "").searchParams.get("store_id")).toBe(STORE);
    await shot(page, "products-catalog-store", appLocale);
    await page.goto(`/next/products/product/${P1}`);
    await expect(
      page.getByRole("link", { name: new RegExp(c.linkStock("Nasr City")) }),
    ).toHaveAttribute("href", `/inventory/stores/${STORE}/products/${P1}`);
  });

  test("at 390 the product page's Edit and Retire stay inside the screen (RT-1802)", async ({
    page,
  }) => {
    await mockProducts(page, true);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/next/products/product/${P1}`);
    for (const id of ["#d-prod-retire-open", "#d-prod-edit-open"]) {
      const box = await page.locator(".d-prod-headacts").locator(id).first().boundingBox();
      expect(box, id).toBeTruthy();
      if (!box) continue;
      expect(box.x, id).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, id).toBeLessThanOrEqual(390);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    // The codes table is wider than the phone: it scrolls in its own region, which shows the cue.
    const wrap = page.locator(".d-tablewrap[data-scrolls]").first();
    await expect(wrap).toHaveAttribute("tabindex", "0");
    expect(await wrap.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain("gradient");
  });

  test("a retired product has its banner and no write links", async ({ page, appLocale }) => {
    const c = productsCopyFor(appLocale);
    await mockProducts(page, false, true);
    await page.goto(`/next/products/product/${P1}`);
    await expect(page.getByText(c.retiredBanner)).toBeVisible();
    await expect(page.getByRole("button", { name: c.editProduct })).toHaveCount(0);
    await expect(page.getByRole("button", { name: c.retireProduct })).toHaveCount(0);
    await shot(page, "products-retired", appLocale);
  });

  test("Stock's Open Products link opens the VNext Products workspace", async ({
    page,
    appLocale,
  }) => {
    const s = stockCopyFor(appLocale);
    await mockProducts(page, false);
    await page.route("**/api/v1/inventory/low-stock**", (r) =>
      r.fulfill(
        json({
          asOf: new Date().toISOString(),
          completeness: "received_only",
          storeId: null,
          limit: 50,
          evaluatedCount: 0,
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
    await page.goto("/next/stock/low");
    await expect(page.getByRole("link", { name: s.openProducts })).toHaveAttribute(
      "href",
      "/next/products",
    );
  });

  test("no sideways scroll, and 44px targets at 390", async ({ page }) => {
    // 30 paths over five widths: about 30s alone, more under parallel load (RT-1757 added a section).
    test.setTimeout(60_000);
    await mockProducts(page, true);
    for (const [w, h] of [
      [1440, 900],
      [1280, 800],
      [1024, 768],
      [768, 1024],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of [
        "/next/products",
        `/next/products?sel=${P1}`,
        `/next/products/product/${P1}`,
        `/next/products/product/${P1}?panel=stores`,
        `/next/products/product/${P1}?panel=edit`,
        `/next/products/product/${P1}?panel=codes`,
      ]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(over, `${path} at ${w}px`).toBeLessThanOrEqual(0);
        if (w === 390) {
          const small = await page.evaluate(() =>
            [
              ...document.querySelectorAll<HTMLElement>(
                "main a, main button, [data-ui=vnext] .d-insp a, [data-ui=vnext] .d-insp button",
              ),
            ]
              .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
              .map((el) => ({ t: el.textContent?.trim(), h: el.getBoundingClientRect().height }))
              .filter((x) => x.h > 0 && x.h < 44),
          );
          expect(small, `${path} targets at 390`).toEqual([]);
        }
      }
    }
  });

  test("the phone bottom bar never covers content (390)", async ({ page, appLocale }) => {
    await mockProducts(page, true);
    await page.setViewportSize({ width: 390, height: 844 });
    // Scrolled to the end, the page's last content sits above the fixed bottom bar.
    for (const path of ["/next/products", `/next/products/product/${P1}`]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const gap = await page.evaluate(() => {
        const bar = document.querySelector<HTMLElement>("[data-ui=vnext] .d-bottom");
        const panels = [
          ...document.querySelectorAll<HTMLElement>("[data-ui=vnext] .d-ws .d-panel"),
        ];
        const last = panels[panels.length - 1];
        // A fixed element has no offsetParent: ask its computed display instead.
        if (!bar || !last || getComputedStyle(bar).display === "none") return null;
        return bar.getBoundingClientRect().top - last.getBoundingClientRect().bottom;
      });
      expect(gap, `${path}: bottom bar is shown and clear of the last panel`).not.toBeNull();
      expect(gap as number, path).toBeGreaterThanOrEqual(0);
    }
    // The slide-over sits above the bar: its footer action is the element actually hit.
    await page.goto(`/next/products?sel=${P1}`);
    const open = page
      .getByRole("complementary")
      .getByRole("link", { name: productsCopyFor(appLocale).openPage });
    await expect(open).toBeVisible();
    const hit = await open.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return r.bottom <= window.innerHeight && (at === el || el.contains(at));
    });
    expect(hit, "the inspector's footer link is on top and inside the viewport").toBe(true);
  });

  test("slide-over: a backdrop click closes it, focus returns, and widening frees the list", async ({
    page,
  }) => {
    await mockProducts(page, false);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto("/next/products");
    const row = page.locator(`a[data-prod-row="${P1}"]`);
    await row.click();
    const insp = page.getByRole("complementary");
    await expect(insp).toBeVisible();
    // The backdrop stays live while the list is inert; a click on the dimmed page closes the sheet.
    // Click the page on the side the sheet does not cover (the sheet sits at the inline end).
    const box = await insp.boundingBox();
    const x = box && box.x > 200 ? 40 : 1024 - 40;
    await page.mouse.click(x, 700);
    await expect(insp).toHaveCount(0);
    await expect(row).toBeFocused();
    // Opened as a sheet, then widened past 1280: the list is no longer inert.
    await row.click();
    await expect(insp).toBeVisible();
    await expect.poll(() => row.evaluate((el) => el.closest("[inert]") !== null)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(() => row.evaluate((el) => el.closest("[inert]") !== null)).toBe(false);
  });

  test("the inspector is a slide-over below 1280 and beside the list from 1280", async ({
    page,
  }) => {
    await mockProducts(page, false);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/next/products?sel=${P1}`);
    const insp = page.getByRole("complementary");
    await expect(insp).toBeVisible();
    expect(await insp.evaluate((el) => getComputedStyle(el).position)).not.toBe("fixed");
    await page.setViewportSize({ width: 1279, height: 800 });
    await expect.poll(() => insp.evaluate((el) => getComputedStyle(el).position)).toBe("fixed");
    await page.keyboard.press("Escape");
    await expect(insp).toHaveCount(0);
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing, ${theme}`, async ({ page, appLocale }) => {
      await mockProducts(page, true);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const path of [
        "/next/products",
        `/next/products?sel=${P1}`,
        `/next/products/product/${P1}`,
        `/next/products/product/${P1}?panel=stores`,
        `/next/products/product/${P1}?panel=edit`,
        `/next/products/product/${P1}?panel=codes`,
      ]) {
        await page.goto(path);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        if (theme === "dark") {
          await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
        } else {
          await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");
        }
        await expectNoAxeViolations(page, `products ${path} ${theme} ${appLocale}`);
      }
    });
  }

  test("axe finds nothing in forced colours, with reduced motion", async ({ page, appLocale }) => {
    await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
    await mockProducts(page, true);
    for (const path of [
      "/next/products",
      `/next/products/product/${P1}`,
      `/next/products/product/${P1}?panel=stores`,
      `/next/products/product/${P1}?panel=edit`,
      `/next/products/product/${P1}?panel=codes`,
    ]) {
      await page.goto(path);
      await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
      await page.waitForLoadState("networkidle");
      // Forced colours: every WCAG rule except color-contrast, which axe cannot compute against the
      // system palette (store-list.spec.ts notes the same page-wide). Pixel contrast stays under RT-1727.
      const results = await new AxeBuilder({
        page: page as unknown as ConstructorParameters<typeof AxeBuilder>[0]["page"],
      })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .disableRules(["color-contrast"])
        .analyze();
      expect(results.passes.length).toBeGreaterThan(10);
      expect(
        results.violations.map((v) => v.id),
        `${path} forced ${appLocale}`,
      ).toEqual([]);
    }
  });

  test("S2: the inspector links to the page's store values drawer; no request opens it", async ({
    page,
    appLocale,
  }) => {
    const c = productsCopyFor(appLocale);
    const calls = await mockProducts(page, true);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/next/products");
    await page.getByRole("link", { name: "Olive oil 1L" }).click();
    const insp = page.getByRole("complementary");
    await expect(insp).toBeVisible();
    await insp.getByRole("link", { name: c.storeValuesOpen }).click();
    await expect(page).toHaveURL(new RegExp(`/next/products/product/${P1}\\?panel=stores$`));
    const drawer = page.getByRole("dialog", { name: new RegExp(c.storeValues) });
    await expect(drawer).toBeVisible();
    // The store in scope first, marked; each store's own value beside the organization value.
    const stores = drawer.getByRole("region");
    await expect(stores).toHaveCount(2);
    await expect(stores.first().getByText(c.storeInView)).toBeVisible();
    await expect(stores.first().getByText("99.00 EGP")).toBeVisible();
    await expect(stores.first().getByText("120.50 EGP")).toBeVisible();
    await expect(stores.nth(1).getByText("reduced")).toBeVisible();
    await expect(drawer.getByRole("textbox")).toHaveCount(0);
    // S3b: each store has its own Change; no classic link is left.
    await expect(drawer.getByRole("button", { name: new RegExp(`^${c.changeStore}`) })).toHaveCount(
      2,
    );
    await expect(drawer.getByRole("link")).toHaveCount(0);
    await shot(page, "products-drawer", appLocale);
    // One detail read and one tracking-profile read in all; closing and reopening asks for nothing.
    const detailReads = () =>
      apiCalls(calls).filter((x) => x.url.endsWith(`/catalog/products/${P1}`)).length;
    const trackReads = () =>
      apiCalls(calls).filter((x) => x.url.endsWith(`/catalog/products/${P1}/tracking-profile`))
        .length;
    await expect.poll(trackReads).toBe(1);
    expect(detailReads()).toBe(1);
    const before = apiCalls(calls).length;
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    const opener = page.getByRole("button", { name: c.storeValuesOpen });
    await expect(opener).toBeFocused();
    await opener.click();
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("button", { name: c.close })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
    // Opened from the page, the browser's Back closes the drawer and stays on the product page.
    await opener.click();
    await expect(drawer).toBeVisible();
    await page.goBack();
    await expect(drawer).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/next/products/product/${P1}$`));
    expect(apiCalls(calls).length).toBe(before);
    expect(apiCalls(calls).filter((x) => x.method !== "GET")).toEqual([]);
    // The tracking profile section (owner) says the profile is locked.
    const track = page.getByRole("region", { name: c.trackingProfile });
    await expect(track.getByText(c.profileLocked, { exact: true })).toBeVisible();
  });

  for (const [w, h] of [
    [1024, 768],
    [390, 844],
  ] as const) {
    test(`S2 drawer at ${w}: a backdrop click closes it and the bottom bar never covers it`, async ({
      page,
      appLocale,
    }) => {
      const c = productsCopyFor(appLocale);
      await mockProducts(page, true);
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`/next/products/product/${P1}`);
      const opener = page.getByRole("button", { name: c.storeValuesOpen });
      await opener.click();
      const drawer = page.getByRole("dialog", { name: new RegExp(c.storeValues) });
      await expect(drawer).toBeVisible();
      // Its close button and a store's Change are the elements actually hit, inside the viewport.
      for (const target of [
        drawer.getByRole("button", { name: c.close }),
        drawer.getByRole("button", { name: new RegExp(`^${c.changeStore}`) }).last(),
      ]) {
        const hit = await target.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return r.bottom <= window.innerHeight && (at === el || el.contains(at));
        });
        expect(hit, "drawer control is on top and inside the viewport").toBe(true);
      }
      if (w > 760) {
        // The backdrop is live: a click on the dimmed page beside the drawer closes it.
        const box = await drawer.boundingBox();
        const x = box && box.x > 200 ? 40 : w - 40;
        await page.mouse.click(x, h / 2);
      } else {
        await drawer.getByRole("button", { name: c.close }).click();
      }
      await expect(drawer).toHaveCount(0);
      await expect(opener).toBeFocused();
    });
  }

  test("S3a: edit sends one PATCH with only the change; the page shows its answer, no read follows", async ({
    page,
    appLocale,
  }) => {
    const c = productsCopyFor(appLocale);
    const calls = await mockProducts(page, false);
    const bodies: unknown[] = [];
    await page.route(`**/api/v1/catalog/products/${P1}`, (r) => {
      if (r.request().method() !== "PATCH") return r.fallback();
      bodies.push(r.request().postDataJSON());
      return r.fulfill(
        json({
          summary: summary(P1, "Olive oil 2L", { updatedAt: "2026-12-08T10:00:00Z" }),
          description: "Extra virgin, cold pressed.",
          expiryRequired: true,
          sourceGlobalProductId: null,
          createdAt: "2026-11-01T10:00:00Z",
          identifiers: [],
          storeOverrides: [],
        }),
      );
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/next/products/product/${P1}`);
    const opener = page.getByRole("button", { name: c.editProduct });
    await opener.click();
    const sheet = page.getByRole("dialog", { name: new RegExp(c.editProduct) });
    await expect(sheet).toBeVisible();
    const name = sheet.getByRole("textbox").first();
    await expect(name).toBeFocused();
    await page.waitForLoadState("networkidle");
    await shot(page, "products-edit", appLocale);
    const detailReads = () =>
      apiCalls(calls).filter((x) => x.method === "GET" && x.url.endsWith(`/catalog/products/${P1}`))
        .length;
    const before = detailReads();
    await name.fill("Olive oil 2L");
    await sheet.locator('button[type="submit"]').click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1, name: "Olive oil 2L" })).toBeVisible();
    await expect(page.locator(".d-prod-toast")).toHaveText(c.saved);
    await shot(page, "products-edit-saved", appLocale);
    await expect(opener).toBeFocused();
    expect(bodies).toEqual([{ expectedUpdatedAt: "2026-12-06T10:00:00Z", name: "Olive oil 2L" }]);
    expect(detailReads()).toBe(before);
    expect(apiCalls(calls).filter((x) => x.method === "PATCH")).toHaveLength(1);
  });

  test("S3a: unsaved changes are never dropped silently (Esc, Back)", async ({
    page,
    appLocale,
  }) => {
    const c = productsCopyFor(appLocale);
    const calls = await mockProducts(page, false);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/next/products/product/${P1}`);
    await page.getByRole("button", { name: c.editProduct }).click();
    const sheet = page.getByRole("dialog", { name: new RegExp(c.editProduct) });
    await sheet.getByRole("textbox").first().fill("Typed");
    await page.keyboard.press("Escape");
    const ask = page.getByRole("alertdialog", { name: c.discardTitle });
    await expect(ask).toBeVisible();
    await shot(page, "products-edit-discard", appLocale);
    await expectNoAxeViolations(page, `products discard ${appLocale}`);
    // Tab stays in the question, both ways (the sheet under it does not take the key).
    await ask.getByRole("button", { name: c.discard }).focus();
    await page.keyboard.press("Shift+Tab");
    await expect(ask.getByRole("button", { name: c.keepEditing })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(ask.getByRole("button", { name: c.discard })).toBeFocused();
    await ask.getByRole("button", { name: c.keepEditing }).click();
    await expect(sheet.getByRole("textbox").first()).toHaveValue("Typed");
    await page.goBack();
    await expect(ask).toBeVisible();
    await expect(page).toHaveURL(/panel=edit/);
    await expect(sheet.getByRole("textbox").first()).toHaveValue("Typed");
    await ask.getByRole("button", { name: c.discard }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/next/products/product/${P1}$`));
    expect(apiCalls(calls).filter((x) => x.method !== "GET")).toHaveLength(0);
  });

  test("RT-1744: Back closes a linked panel on the page, and waits for a save in flight", async ({
    page,
    appLocale,
  }) => {
    const c = productsCopyFor(appLocale);
    await mockProducts(page, true);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    await page.route(`**/api/v1/catalog/products/${P1}`, async (r) => {
      if (r.request().method() !== "PATCH") return r.fallback();
      await gate;
      return r.fulfill(
        json({
          summary: summary(P1, "Olive oil 2L", { updatedAt: "2026-12-08T10:00:00Z" }),
          description: "Extra virgin, cold pressed.",
          expiryRequired: true,
          sourceGlobalProductId: null,
          createdAt: "2026-11-01T10:00:00Z",
          identifiers: [],
          storeOverrides: [],
        }),
      );
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    // The inspector's link opens the drawer; Back closes it on the page, a second Back leaves.
    await page.goto("/next/products");
    await page.getByRole("link", { name: "Olive oil 1L" }).click();
    await page.getByRole("complementary").getByRole("link", { name: c.storeValuesOpen }).click();
    const drawer = page.getByRole("dialog", { name: new RegExp(c.storeValues) });
    await expect(drawer).toBeVisible();
    await page.goBack();
    await expect(drawer).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/next/products/product/${P1}$`));
    await page.goBack();
    await expect(page).toHaveURL(/\/next\/products(\?|$)/);
    // A pasted edit link: Back during the save keeps the sheet; it closes when the save lands.
    await page.goto(`/next/products/product/${P1}?panel=edit`);
    const sheet = page.getByRole("dialog", { name: new RegExp(c.editProduct) });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("textbox").first().fill("Olive oil 2L");
    await sheet.locator('button[type="submit"]').click();
    await expect(sheet.locator('button[type="submit"]')).toHaveAttribute("aria-busy", "true");
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/next/products/product/${P1}$`));
    await expect(sheet).toBeVisible();
    release();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.locator(".d-prod-toast")).toHaveText(c.saved);
    await expect(page.getByRole("heading", { level: 1, name: "Olive oil 2L" })).toBeVisible();
    await expect(page.getByRole("button", { name: c.editProduct })).toBeFocused();
  });

  test("S3a: retire asks once, states the consequence, sends one command", async ({
    page,
    appLocale,
  }) => {
    const c = productsCopyFor(appLocale);
    const calls = await mockProducts(page, false);
    const sent: unknown[] = [];
    await page.route(`**/api/v1/catalog/products/${P1}/retire`, (r) => {
      sent.push(r.request().postDataJSON());
      return r.fulfill(
        json({
          summary: summary(P1, "Olive oil 1L", { status: "retired" }),
          description: null,
          expiryRequired: true,
          sourceGlobalProductId: null,
          createdAt: "2026-11-01T10:00:00Z",
          identifiers: [],
          storeOverrides: [],
        }),
      );
    });
    await page.goto(`/next/products/product/${P1}`);
    await page.getByRole("button", { name: c.retireProduct }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByText(c.retireStores)).toBeVisible();
    await page.waitForLoadState("networkidle");
    await shot(page, "products-retire-confirm", appLocale);
    await dialog.getByRole("button").last().click();
    await expect(page.getByText(c.retiredBanner)).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: c.editProduct })).toHaveCount(0);
    expect(sent).toEqual([{ expectedUpdatedAt: "2026-12-06T10:00:00Z" }]);
    expect(apiCalls(calls).filter((x) => x.method === "POST")).toHaveLength(1);
    await shot(page, "products-retired-now", appLocale);
  });

  test("S3b: a store's values change in the drawer: one PUT with only the change, no read follows", async ({
    page,
    appLocale,
    t,
  }) => {
    const c = productsCopyFor(appLocale);
    const calls = await mockProducts(page, true);
    const sent: unknown[] = [];
    await page.route(`**/api/v1/catalog/products/${P1}/store-overrides/${OTHER}`, (r) => {
      sent.push(r.request().postDataJSON());
      return r.fulfill(
        json({
          summary: summary(P1, "Olive oil 1L"),
          description: null,
          expiryRequired: true,
          sourceGlobalProductId: null,
          createdAt: "2026-11-01T10:00:00Z",
          identifiers: [],
          storeOverrides: [
            {
              storeId: OTHER,
              price: null,
              isActive: true,
              taxCategory: "reduced",
              updatedAt: "2026-12-08T10:00:00Z",
            },
          ],
        }),
      );
    });
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`/next/products/product/${P1}?panel=stores`);
      const drawer = page.getByRole("dialog", { name: new RegExp(c.storeValues) });
      await drawer
        .getByRole("button", { name: new RegExp(`^${c.changeStore}`) })
        .last()
        .click();
      const form = drawer
        .getByRole("region")
        .filter({ has: page.getByRole("button", { name: t("catalog.override.save") }) });
      await expect(form).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoAxeViolations(page, `products store edit ${w} ${appLocale}`);
      await shot(page, `products-store-edit-${w}`, appLocale);
    }
    const drawer = page.getByRole("dialog", { name: new RegExp(c.storeValues) });
    await drawer
      .getByRole("button", { name: t("catalog.override.availability.available"), exact: true })
      .click();
    await drawer.getByRole("button", { name: t("catalog.override.save") }).click();
    await expect(drawer.getByRole("button", { name: t("catalog.override.save") })).toHaveCount(0);
    expect(sent).toEqual([{ expectedUpdatedAt: "2026-11-02T10:00:00Z", isActive: true }]);
    const writes = apiCalls(calls).filter((x) => x.method !== "GET");
    expect(writes).toHaveLength(1);
    expect(writes[0]?.method).toBe("PUT");
  });

  test("RT-1757: stock levels: set the tenant level in its sheet, one keyed PUT, 44px at 390", async ({
    page,
    appLocale,
    t,
  }) => {
    const calls = await mockProducts(page, true);
    const sent: { body: unknown; key: string | null }[] = [];
    await page.route(`**/api/v1/catalog/products/${P1}/stock-levels`, (r) => {
      if (r.request().method() !== "PUT") return r.fulfill(json(LEVELS));
      sent.push({
        body: r.request().postDataJSON(),
        key: r.request().headers()["idempotency-key"] ?? null,
      });
      return r.fulfill(
        json({
          ...LEVELS,
          tenantLevel: {
            reorderLevel: "12",
            criticalLevel: "2",
            updatedAt: "2026-12-10T10:00:00Z",
          },
        }),
      );
    });
    const section = page.getByRole("region", { name: t("catalog.stockLevels.title") });
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`/next/products/product/${P1}`);
      await expect(section.getByText("5", { exact: true })).toBeVisible();
      await section
        .getByRole("button", { name: t("catalog.stockLevels.action.changeTenant") })
        .click();
      const sheet = page.getByRole("dialog", { name: t("catalog.stockLevels.drawer.tenantTitle") });
      await expect(sheet).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoAxeViolations(page, `products level sheet ${w} ${appLocale}`);
      await shot(page, `products-level-sheet-${w}`, appLocale);
      if (w === 390) {
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(over).toBeLessThanOrEqual(0);
        const small = await page.evaluate(() =>
          [
            ...document.querySelectorAll<HTMLElement>(
              "main button, [role=dialog] button, [role=dialog] input",
            ),
          ]
            .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
            .map((el) => ({ t: el.textContent?.trim(), h: el.getBoundingClientRect().height }))
            .filter((x) => x.h > 0 && x.h < 44),
        );
        expect(small).toEqual([]);
      }
    }
    const sheet = page.getByRole("dialog", { name: t("catalog.stockLevels.drawer.tenantTitle") });
    await sheet.getByRole("textbox", { name: t("catalog.stockLevels.field.reorder") }).fill("12");
    await sheet.getByRole("button", { name: t("catalog.stockLevels.save") }).click();
    await expect(sheet).toHaveCount(0);
    await expect(section.getByText("12", { exact: true })).toBeVisible();
    await shot(page, "products-levels-saved-390", appLocale);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toEqual({
      expectedUpdatedAt: "2026-12-01T10:00:00Z",
      reorderLevel: "12",
      criticalLevel: "2",
    });
    expect(sent[0]?.key).toMatch(/^[\x21-\x7E]{16,128}$/);
    const writes = apiCalls(calls).filter((x) => x.method !== "GET");
    expect(writes).toHaveLength(1);
  });

  test("S3b: unsaved store values are never dropped silently (Esc, Back)", async ({
    page,
    appLocale,
    t,
  }) => {
    const c = productsCopyFor(appLocale);
    const calls = await mockProducts(page, true);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/next/products/product/${P1}`);
    await page.getByRole("button", { name: c.storeValuesOpen }).click();
    const drawer = page.getByRole("dialog", { name: new RegExp(c.storeValues) });
    await drawer
      .getByRole("button", { name: new RegExp(`^${c.changeStore}`) })
      .first()
      .click();
    const available = drawer.getByRole("button", {
      name: t("catalog.override.availability.available"),
      exact: true,
    });
    await available.click();
    await page.keyboard.press("Escape");
    const ask = page.getByRole("alertdialog", { name: c.discardTitle });
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: c.keepEditing }).click();
    await expect(available).toHaveAttribute("aria-pressed", "true");
    await page.goBack();
    await expect(ask).toBeVisible();
    await expect(page).toHaveURL(/panel=stores/);
    await expect(available).toHaveAttribute("aria-pressed", "true");
    await ask.getByRole("button", { name: c.discard }).click();
    await expect(drawer).toHaveCount(0);
    expect(apiCalls(calls).filter((x) => x.method !== "GET")).toHaveLength(0);
  });

  test("S3b: add a code exactly as typed, retire one after a confirm", async ({
    page,
    appLocale,
    t,
  }) => {
    const calls = await mockProducts(page, false);
    const added: unknown[] = [];
    const retired: unknown[] = [];
    const answer = (identifiers: unknown[]) =>
      json({
        summary: summary(P1, "Olive oil 1L"),
        description: null,
        expiryRequired: true,
        sourceGlobalProductId: null,
        createdAt: "2026-11-01T10:00:00Z",
        identifiers,
        storeOverrides: [],
      });
    await page.route(`**/api/v1/catalog/products/${P1}/identifiers`, (r) => {
      added.push(r.request().postDataJSON());
      return r.fulfill({ ...answer([]), status: 201 });
    });
    await page.route(`**/api/v1/catalog/products/${P1}/identifiers/retire`, (r) => {
      retired.push(r.request().postDataJSON());
      return r.fulfill(answer([]));
    });
    await page.goto(`/next/products/product/${P1}`);
    await page.getByRole("button", { name: t("catalog.identifier.add.start") }).click();
    const sheet = page.getByRole("dialog", { name: new RegExp(t("catalog.identifier.add.title")) });
    await expect(page).toHaveURL(/panel=codes/);
    await sheet
      .getByRole("textbox", { name: new RegExp(t("catalog.identifier.field.value")) })
      .fill("٠١٢ 9");
    await expect(
      sheet.getByText(t("catalog.identifier.warning.arabicDigits"), { exact: false }),
    ).toBeVisible();
    await page.waitForLoadState("networkidle");
    await shot(page, "products-code-add", appLocale);
    await sheet.getByRole("button", { name: t("catalog.identifier.add.submit") }).click();
    await expect(sheet).toHaveCount(0);
    expect(added).toEqual([
      { identifierType: "barcode", value: "٠١٢ 9", storeId: null, sourceSystem: null },
    ]);
    await page.goto(`/next/products/product/${P1}`);
    await page
      .getByRole("button", {
        name: new RegExp(`^${t("catalog.identifier.retire.start")}.*0006221000011`),
      })
      .click();
    const confirm = page.getByRole("alertdialog", { name: t("catalog.identifier.retire.title") });
    await expect(confirm.getByText(t("catalog.identifier.retire.consequence"))).toBeVisible();
    await shot(page, "products-code-retire", appLocale);
    await confirm.getByRole("button", { name: t("catalog.identifier.retire.confirm") }).click();
    await expect(confirm).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: t("catalog.identifier.add.start") }),
    ).toBeFocused();
    expect(retired).toEqual([
      { identifierType: "barcode", value: "0006221000011", storeId: null, sourceSystem: null },
    ]);
    expect(apiCalls(calls).filter((x) => x.method === "POST")).toHaveLength(2);
  });

  test("keyboard: the row link opens the inspector and focus returns to it", async ({ page }) => {
    await mockProducts(page, false);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/next/products");
    const link = page.getByRole("link", { name: "Olive oil 1L" });
    await link.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("complementary")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(link).toBeFocused();
  });
});

test("review screenshots: matrix at 1440, 1280, 1024, 768 and 390", async ({ page, appLocale }) => {
  test.skip(!SHOTS, "PRODUCTS_SHOTS_DIR not set");
  test.setTimeout(300_000);
  await mockProducts(page, true);
  for (const theme of ["light", "dark"] as const) {
    // One stored choice per pass (no stacked init scripts), then every capture checks it applied.
    await page.goto("/next/products");
    await page.evaluate((t) => window.localStorage.setItem("rt.theme.v1:user:u1", t), theme);
    for (const [w, h] of [
      [1440, 900],
      [1280, 800],
      [1024, 768],
      [768, 1024],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const [name, path] of [
        ["catalog", "/next/products"],
        ["inspector", `/next/products?sel=${P1}`],
        ["page", `/next/products/product/${P1}`],
        ["drawer", `/next/products/product/${P1}?panel=stores`],
        ["edit", `/next/products/product/${P1}?panel=edit`],
        ["codes", `/next/products/product/${P1}?panel=codes`],
      ] as const) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        if (theme === "dark")
          await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
        else await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");
        await page.screenshot({
          path: `${SHOTS}/matrix-${name}-${w}-${theme}-${appLocale}.png`,
          fullPage: true,
        });
      }
    }
  }
});

test.describe("VNext Products: preview gate", () => {
  test("a cashier, a role VNext does not admit, never reaches the workspace (RT-1750)", async ({
    page,
    appLocale,
  }) => {
    const c = productsCopyFor(appLocale);
    await mockRealisticApi(page, {
      ...ctx(null),
      active_role_code: "cashier",
      memberships: [{ tenant_id: "t1", role_code: "cashier", store_access_kind: "specific" }],
    });
    await page.goto("/next/products");
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("heading", { level: 1, name: c.title })).toHaveCount(0);
  });
});
