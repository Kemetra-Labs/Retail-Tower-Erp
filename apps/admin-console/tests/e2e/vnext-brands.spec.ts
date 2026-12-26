import { productsCopyFor } from "../../src/next/products/copy";
import { expectNoAxeViolations } from "./axe";
import { mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1743 (S5): the Brands view of the VNext Products workspace in the real built shell (owner
 * preview), against a mocked Backend-Core: list, search, a brand's products, create (keyed) and
 * rename (expectedUpdatedAt), including a stale rename; no sideways scroll and 44px targets at 390;
 * axe in light and dark. When `PRODUCTS_SHOTS_DIR` is set it also writes the review screenshots.
 * Store manager evidence is in tests/unit/vnext-brands-page.test.tsx: the preview is owner-only.
 */
const SHOTS = process.env.PRODUCTS_SHOTS_DIR;
const B1 = "0190f000-0000-7000-8000-0000000000b1";
const B2 = "0190f000-0000-7000-8000-0000000000b2";
const B3 = "0190f000-0000-7000-8000-0000000000b9";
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
type Brand = { brandId: string; name: string; updatedAt: string };
type Call = { method: string; url: string; body: string | null; key: string | null };

/** A stateful brand list: writes change what the next read returns, as the server would. */
async function mockBrands(page: Page, opts: { staleOnce?: boolean } = {}) {
  const calls: Call[] = [];
  const rows = new Map<string, Brand>([
    [B1, { brandId: B1, name: "Nile Valley", updatedAt: "2026-11-01T10:00:00.000Z" }],
    [B2, { brandId: B2, name: "Delta Farms", updatedAt: "2026-11-02T10:00:00.000Z" }],
  ]);
  let stale = opts.staleOnce === true;
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/catalog/brands")) {
      calls.push({
        method: r.method(),
        url: r.url(),
        body: r.postData(),
        key: r.headers()["idempotency-key"] ?? null,
      });
    }
  });
  await mockRealisticApi(page, ctx);
  await page.route("**/api/v1/catalog/brands", (r) => {
    if (r.request().method() === "POST") {
      const { name } = JSON.parse(r.request().postData() ?? "{}") as { name: string };
      const made = { brandId: B3, name, updatedAt: "2026-12-09T10:00:00.000Z" };
      rows.set(B3, made);
      return r.fulfill(json(made, 201));
    }
    const items = [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
    return r.fulfill(json({ items }));
  });
  await page.route(/\/api\/v1\/catalog\/brands\/[^/?]+$/, (r) => {
    const id = r.request().url().split("/").pop() ?? "";
    const row = rows.get(id);
    if (!row) return r.fulfill(json({ error: { code: "not_found" } }, 404));
    const body = JSON.parse(r.request().postData() ?? "{}") as {
      name: string;
      expectedUpdatedAt: string;
    };
    if (stale) {
      // Someone else renamed it first.
      stale = false;
      rows.set(id, { ...row, name: "Delta Farms Co", updatedAt: "2026-12-09T09:00:00.000Z" });
      return r.fulfill(json({ error: { code: "stale_write", request_id: "req-9" } }, 409));
    }
    if (body.expectedUpdatedAt !== row.updatedAt) {
      return r.fulfill(json({ error: { code: "stale_write" } }, 409));
    }
    const done = { ...row, name: body.name, updatedAt: "2026-12-09T11:00:00.000Z" };
    rows.set(id, done);
    return r.fulfill(json(done));
  });
  await page.route("**/api/v1/catalog/products?**", (r) =>
    r.fulfill(json({ items: [], nextCursor: null })),
  );
  return calls;
}

const writes = (calls: Call[]) => calls.filter((x) => x.method !== "GET");
const PATH = "/next/products/brands";

test.describe("VNext Products: brands (owner)", () => {
  test("list, search, and a brand's products through the Catalog filter", async ({
    page,
    appLocale,
  }) => {
    const c = productsCopyFor(appLocale);
    const calls = await mockBrands(page);
    await page.goto(PATH);
    await expect(page.getByRole("link", { name: c.tBrands })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(page.getByRole("link", { name: "Nile Valley" })).toBeVisible();
    await expect(page.getByText(c.brandWords.shown(2, 2))).toBeVisible();
    await page.getByRole("searchbox").fill("delta");
    await expect(page.getByRole("link", { name: "Nile Valley" })).toHaveCount(0);
    await expect(page.getByText(c.brandWords.shown(1, 2))).toBeVisible();
    // The search is local: still one read.
    expect(calls.filter((x) => x.method === "GET")).toHaveLength(1);
    await page.getByRole("link", { name: "Delta Farms" }).click();
    await expect(page).toHaveURL(new RegExp(`/next/products\\?brand=${B2}$`));
  });

  test("create sends one keyed POST; Back closes a form and stays on the view", async ({
    page,
    appLocale,
  }) => {
    const c = productsCopyFor(appLocale);
    const calls = await mockBrands(page);
    await page.goto(PATH);
    await page.locator("#d-brand-new").click();
    await expect(page).toHaveURL(/panel=brand-new/);
    await page.goBack();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`${PATH}$`));
    await page.locator("#d-brand-new").click();
    await page.getByRole("dialog").getByRole("textbox").fill("  Sinai Gold ");
    await page.locator(".d-prod-drawer__f .d-btn--primary").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText(c.brandWords.created).first()).toBeAttached();
    await expect(page.getByRole("link", { name: "Sinai Gold" })).toBeVisible();
    expect(writes(calls)).toHaveLength(1);
    expect(JSON.parse(writes(calls)[0]?.body ?? "{}")).toEqual({ name: "Sinai Gold" });
    expect(writes(calls)[0]?.key?.length ?? 0).toBeGreaterThanOrEqual(16);
  });

  test("rename sends expectedUpdatedAt; a stale answer keeps the text and the next Save wins", async ({
    page,
    appLocale,
  }) => {
    const c = productsCopyFor(appLocale);
    const calls = await mockBrands(page, { staleOnce: true });
    await page.goto(PATH);
    await page.locator(`#d-brand-rn-${B2}`).click();
    const field = page.getByRole("dialog").getByRole("textbox");
    await expect(field).toHaveValue("Delta Farms");
    await field.fill("Delta Fresh");
    await page.locator(".d-prod-drawer__f .d-btn--primary").click();
    await expect(
      page.getByRole("dialog").getByText(c.brandWords.currentName("Delta Farms Co")),
    ).toBeVisible();
    await expect(field).toHaveValue("Delta Fresh");
    await page.locator(".d-prod-drawer__f .d-btn--primary").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Delta Fresh" })).toBeVisible();
    const patches = writes(calls);
    expect(patches).toHaveLength(2);
    expect(JSON.parse(patches[0]?.body ?? "{}").expectedUpdatedAt).toBe("2026-11-02T10:00:00.000Z");
    expect(JSON.parse(patches[1]?.body ?? "{}").expectedUpdatedAt).toBe("2026-12-09T09:00:00.000Z");
  });

  test("no sideways scroll, and 44px targets at 390", async ({ page }) => {
    await mockBrands(page);
    for (const [w, h] of [
      [1440, 900],
      [1280, 800],
      [1024, 768],
      [768, 1024],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of [PATH, `${PATH}?panel=brand-new`]) {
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
                "main a, main button, [data-ui=vnext] .d-prod-drawer button",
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
      await mockBrands(page);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const path of [PATH, `${PATH}?panel=brand-new`, `${PATH}?panel=brand-rename:${B1}`]) {
        await page.goto(path);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `brands ${path} ${theme} ${appLocale}`);
      }
    });
  }
});

test("review screenshots: brands at 1440, 1280, 1024, 768 and 390", async ({ page, appLocale }) => {
  test.skip(!SHOTS, "PRODUCTS_SHOTS_DIR not set");
  test.setTimeout(300_000);
  await mockBrands(page);
  for (const theme of ["light", "dark"] as const) {
    await page.goto(PATH);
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
        ["list", PATH],
        ["create", `${PATH}?panel=brand-new`],
        ["rename", `${PATH}?panel=brand-rename:${B1}`],
      ] as const) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        await page.screenshot({
          path: `${SHOTS}/brands-${name}-${w}-${theme}-${appLocale}.png`,
          fullPage: true,
        });
      }
    }
  }
});
