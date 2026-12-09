import AxeBuilder from "@axe-core/playwright";
import { unmatchedCopyFor } from "../../src/next/products/unmatchedCopy";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1742 (S4): the Unmatched barcodes view of the VNext Products workspace in the real built shell
 * (owner preview), against a mocked Backend-Core. List, inspect, link (picker only), dismiss, bulk
 * dismiss, reopen and the Today row retarget; each write sends exactly one command with the
 * documented body and headers. No sideways scroll and 44px targets at 1440 to 390; axe in light and
 * dark. Store manager evidence is in tests/unit/vnext-products-unmatched.test.tsx: the preview is
 * owner-only, so the real shell never renders it for them. With `PRODUCTS_SHOTS_DIR` set the
 * journeys also write review screenshots.
 */
const SHOTS = process.env.PRODUCTS_SHOTS_DIR;
const I1 = "0190f000-0000-7000-8000-0000000000e1";
const I2 = "0190f000-0000-7000-8000-0000000000e2";
const I3 = "0190f000-0000-7000-8000-0000000000e3";
const P1 = "0190f000-0000-7000-8000-0000000000a1";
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
const item = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  tenant_id: "t1",
  store_id: STORE,
  identifier_type: "barcode",
  identifier_value: `50123456789${id.slice(-2)}`,
  source_system: "pos-cairo-01",
  resolution_status: "pending",
  resolution_action: null,
  resolved_at: null,
  resolved_by: null,
  encountered_at: "2026-12-09T08:00:00Z",
  ...over,
});
const code = (id: string) => `50123456789${id.slice(-2)}`;

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

async function mockUnmatched(page: Page) {
  const calls: Call[] = [];
  page.on("request", (r) => {
    if (!r.url().includes("/api/v1/catalog/")) return;
    let body: unknown = null;
    try {
      body = r.postDataJSON();
    } catch {
      body = r.postData();
    }
    calls.push({
      method: r.method(),
      url: r.url(),
      body,
      key: r.headers()["idempotency-key"] ?? null,
    });
  });
  await mockRealisticApi(page, ctx);
  const pending = [item(I1), item(I2, { source_system: null })];
  const dismissed = [item(I3, { resolution_status: "dismissed", resolution_action: "dismissed" })];
  await page.route("**/api/v1/catalog/unknown-items?*", (r) => {
    const status = new URL(r.request().url()).searchParams.get("status");
    return r.fulfill(
      json({ items: status === "dismissed" ? dismissed : pending, next_cursor: null }),
    );
  });
  await page.route("**/api/v1/catalog/unknown-items/*", (r) => {
    const id = new URL(r.request().url()).pathname.split("/").pop() ?? "";
    const found = [...pending, ...dismissed].find((x) => x.id === id);
    return found ? r.fulfill(json(found)) : r.fulfill(json({ error: { code: "not_found" } }, 404));
  });
  await page.route("**/api/v1/catalog/unknown-items/*/link", (r) =>
    r.fulfill(json(item(I1, { resolution_status: "resolved", resolution_action: "linked" }))),
  );
  await page.route("**/api/v1/catalog/unknown-items/*/dismiss", (r) =>
    r.fulfill(json(item(I1, { resolution_status: "dismissed", resolution_action: "dismissed" }))),
  );
  await page.route("**/api/v1/catalog/unknown-items/*/reopen", (r) =>
    r.fulfill(json(item("0190f000-0000-7000-8000-0000000000e9"), 201)),
  );
  await page.route("**/api/v1/catalog/unknown-items/bulk-dismiss", (r) =>
    r.fulfill(
      json({
        outcomes: [
          { id: I1, outcome: "dismissed" },
          { id: I2, outcome: "already_reconciled" },
        ],
      }),
    ),
  );
  await page.route("**/api/v1/catalog/products?**", (r) =>
    r.fulfill(
      json({
        items: [
          {
            productId: P1,
            name: "Olive oil 1L",
            status: "active",
            primarySku: "OIL-1L",
            primaryBarcode: null,
            defaultPrice: null,
            taxCategory: "standard",
            trackingMode: "none",
            updatedAt: "2026-12-06T10:00:00Z",
          },
        ],
        nextCursor: null,
      }),
    ),
  );
  return calls;
}

const writes = (calls: Call[]) => calls.filter((c) => c.method !== "GET");
const shot = async (page: Page, name: string, locale: string) => {
  if (SHOTS)
    await page.screenshot({ path: `${SHOTS}/unmatched-${name}-${locale}.png`, fullPage: true });
};

test.describe("VNext Products: Unmatched barcodes (owner)", () => {
  test("list and inspect on the existing queue reads, GET only", async ({ page, appLocale }) => {
    const c = unmatchedCopyFor(appLocale);
    const calls = await mockUnmatched(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/next/products/unmatched");
    await expect(page.getByRole("link", { name: c.tab })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("link", { name: code(I1) })).toBeVisible();
    const lists = calls.filter((x) => x.url.includes("/unknown-items?"));
    expect(lists).toHaveLength(1);
    const q = new URL(lists[0]?.url ?? "").searchParams;
    expect(q.get("status")).toBe("pending");
    expect(q.get("sort")).toBe("age_desc");
    expect(q.has("store_id")).toBe(false);
    await shot(page, "list", appLocale);

    await page.getByRole("link", { name: code(I1) }).click();
    const insp = page.getByRole("complementary");
    await expect(insp.getByRole("button", { name: c.link })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`item=${I1}`));
    await shot(page, "inspector", appLocale);
    await page.keyboard.press("Escape");
    await expect(page).not.toHaveURL(/item=/);
    await expect(page.getByRole("link", { name: code(I1) })).toBeFocused();
    expect(writes(calls)).toEqual([]);
  });

  test("link: the product comes from the picker; one POST with its id", async ({
    page,
    appLocale,
  }) => {
    const c = unmatchedCopyFor(appLocale);
    const calls = await mockUnmatched(page);
    await page.goto(`/next/products/unmatched?item=${I1}`);
    await page.getByRole("button", { name: c.link }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("radio", { name: /Olive oil 1L/ }).check();
    await shot(page, "link", appLocale);
    await sheet.getByRole("button", { name: c.linkConfirm, exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const w = writes(calls);
    expect(w).toHaveLength(1);
    expect(w[0]?.url).toMatch(new RegExp(`/unknown-items/${I1}/link$`));
    expect(w[0]?.body).toEqual({ product_id: P1 });
  });

  test("dismiss asks once, then sends one POST", async ({ page, appLocale }) => {
    const c = unmatchedCopyFor(appLocale);
    const calls = await mockUnmatched(page);
    await page.goto(`/next/products/unmatched?item=${I1}`);
    await page.getByRole("complementary").getByRole("button", { name: c.dismiss }).click();
    const ask = page.getByRole("alertdialog");
    await expect(ask.getByText(c.dismissBody)).toBeVisible();
    await shot(page, "dismiss", appLocale);
    await ask.getByRole("button", { name: c.dismissConfirm }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    const w = writes(calls);
    expect(w).toHaveLength(1);
    expect(w[0]?.url).toMatch(new RegExp(`/unknown-items/${I1}/dismiss$`));
  });

  test("bulk dismiss: one keyed POST, each outcome shown", async ({ page, appLocale }) => {
    const c = unmatchedCopyFor(appLocale);
    const calls = await mockUnmatched(page);
    await page.goto("/next/products/unmatched");
    await page.getByRole("checkbox", { name: c.selectAll }).check();
    await expect(page.getByText(c.selected(2))).toBeVisible();
    await page.getByRole("button", { name: c.bulkDismiss }).click();
    await shot(page, "bulk", appLocale);
    await page.getByRole("alertdialog").getByRole("button", { name: c.bulkConfirm }).click();
    const summary = c.bulkResult({ dismissed: 1, alreadyHandled: 1, notFound: 0, noAnswer: 0 });
    await expect(page.locator("main").getByText(summary)).toBeVisible();
    const w = writes(calls);
    expect(w).toHaveLength(1);
    expect(w[0]?.url).toMatch(/\/unknown-items\/bulk-dismiss$/);
    expect(w[0]?.body).toEqual({ ids: [I1, I2].sort() });
    expect(w[0]?.key).toBeTruthy();
  });

  test("reopen: one keyed POST; the inspector follows the new entry", async ({
    page,
    appLocale,
  }) => {
    const c = unmatchedCopyFor(appLocale);
    const calls = await mockUnmatched(page);
    await page.goto(`/next/products/unmatched?status=dismissed&item=${I3}`);
    await page.getByRole("button", { name: c.reopen }).click();
    await expect(page).toHaveURL(/item=0190f000-0000-7000-8000-0000000000e9/);
    await expect(page).toHaveURL(/status=dismissed/);
    const w = writes(calls);
    expect(w).toHaveLength(1);
    expect(w[0]?.url).toMatch(new RegExp(`/unknown-items/${I3}/reopen$`));
    expect(w[0]?.key).toBeTruthy();
  });

  test("Today's unmatched barcodes row opens this view", async ({ page }) => {
    await mockUnmatched(page);
    await page.goto("/next");
    const target = page.locator('a[href="/next/products/unmatched"]');
    await page.locator("#d-today-link-unknown").click();
    await target.first().click();
    await expect(page).toHaveURL(/\/next\/products\/unmatched$/);
    await expect(page.getByRole("link", { name: code(I1) })).toBeVisible();
  });

  test("no sideways scroll, and 44px targets at 390", async ({ page }) => {
    await mockUnmatched(page);
    for (const [w, h] of [
      [1440, 900],
      [1280, 800],
      [1024, 768],
      [768, 1024],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of ["/next/products/unmatched", `/next/products/unmatched?item=${I1}`]) {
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
                "main a, main button, main .d-unm-hit, [data-ui=vnext] .d-insp a, [data-ui=vnext] .d-insp button",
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

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing, ${theme}`, async ({ page, appLocale }) => {
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      await mockUnmatched(page);
      for (const path of ["/next/products/unmatched", `/next/products/unmatched?item=${I1}`]) {
        await page.goto(path);
        await expect(page.getByRole("link", { name: code(I1) })).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `unmatched ${path} ${theme} ${appLocale}`);
      }
    });
  }

  test("axe finds nothing in forced colours, with reduced motion", async ({ page, appLocale }) => {
    await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
    await mockUnmatched(page);
    for (const path of ["/next/products/unmatched", `/next/products/unmatched?item=${I1}`]) {
      await page.goto(path);
      await expect(page.getByRole("link", { name: code(I1) })).toBeVisible();
      await page.waitForLoadState("networkidle");
      // As vnext-products.spec.ts: every WCAG rule except color-contrast, which axe cannot compute
      // against the system palette. Pixel contrast stays under RT-1727.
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
});

test("review screenshots: Unmatched matrix at 1440, 1280, 1024, 768 and 390", async ({
  page,
  appLocale,
}) => {
  test.skip(!SHOTS, "PRODUCTS_SHOTS_DIR not set");
  test.setTimeout(300_000);
  await mockUnmatched(page);
  for (const theme of ["light", "dark"] as const) {
    await page.goto("/next/products/unmatched");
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
        ["list", "/next/products/unmatched"],
        ["inspector", `/next/products/unmatched?item=${I1}`],
        ["dismissed", `/next/products/unmatched?status=dismissed&item=${I3}`],
      ] as const) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        if (theme === "dark")
          await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
        else await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");
        await page.screenshot({
          path: `${SHOTS}/unmatched-matrix-${name}-${w}-${theme}-${appLocale}.png`,
          fullPage: true,
        });
      }
    }
  }
});
