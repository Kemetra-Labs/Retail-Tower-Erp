import { booksCopyFor } from "../../src/next/books/copy";
import { setupCopyFor } from "../../src/next/books/setupCopy";
import { expectNoAxeViolations } from "./axe";
import { mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RTV-147: Books › Item setup in the real shell, against a mocked Backend-Core. The view opens from
 * its tab; the setting changes only after a confirm; a unit goes to the selected product; no
 * sideways scroll; 44px at 390; axe in light and dark. When `BOOKS_SHOTS_DIR` is set, the review
 * screenshots are written there.
 */
const SHOTS = process.env.BOOKS_SHOTS_DIR;
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const ctx = (platformAdmin: boolean) => ({
  user: {
    id: "u1",
    email: "amal@northstar.example",
    display_name: "Amal Saleh",
    is_platform_admin: platformAdmin,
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
});
const id = (n: number) => `0190f000-0000-7000-8000-0000000000c${n}`;
const product = (n: number, name: string, over: object) => ({
  productId: id(n),
  name,
  status: "ready",
  reason: null,
  itemCode: null,
  units: ["قطعة"],
  chosenUnit: null,
  foundItems: [],
  checkedAt: "2026-12-20T09:00:00Z",
  ...over,
});
const PRODUCTS = [
  product(1, "أرز بسمتي ٥ كجم", { status: "needs_decision", reason: "unit_unknown", units: [] }),
  product(2, "Cola 330", {
    status: "needs_decision",
    reason: "several_matches",
    foundItems: [
      { itemCode: "COLA-330", itemName: "Cola 330 ml", matchedBy: ["barcode", "sku"] },
      { itemCode: "COLA-CAN", itemName: "كولا علبة", matchedBy: ["barcode"] },
    ],
  }),
  product(3, "شاي ١٠٠ جم", { status: "suggested", itemCode: "TEA-100", units: [] }),
  product(4, "لبن كامل الدسم", {}),
  product(5, "سكر أبيض", { status: "linked", itemCode: "SUGAR-1KG", units: [] }),
  product(6, "ملح طعام", { status: "waiting", checkedAt: null }),
];
const setup = (mode: "off" | "check" | "create") => ({
  mode,
  creationApprovedAt: mode === "create" ? "2026-12-20T10:00:00Z" : null,
  lastReport: { at: "2026-12-20T09:00:00Z", outcome: "completed", failureCode: null },
  counts: { waiting: 1, ready: 1, suggested: 1, linked: 1, needsDecision: 2 },
  reasons: [
    { reason: "several_matches", count: 1 },
    { reason: "unit_unknown", count: 1 },
  ],
});

async function mockSetup(page: Page, mode: "off" | "check" | "create" = "check", admin = false) {
  let now = mode;
  const writes: { path: string; body: unknown }[] = [];
  await mockRealisticApi(page, ctx(admin));
  await page.route(/\/item-setup(\/|\?|$)/, (r) => {
    const url = new URL(r.request().url());
    if (r.request().method() !== "GET") {
      const body = r.request().postDataJSON();
      writes.push({ path: url.pathname.replace(/^.*\/item-setup/, ""), body });
      if (url.pathname.includes("/products/")) return r.fulfill({ status: 204 });
      now = body.approved ? "create" : body.mode;
      return r.fulfill(json(setup(now)));
    }
    if (!url.pathname.endsWith("/products")) return r.fulfill(json(setup(now)));
    const status = url.searchParams.get("status");
    const reason = url.searchParams.get("reason");
    const items = PRODUCTS.filter(
      (p) => (!status || p.status === status) && (!reason || p.reason === reason),
    );
    return r.fulfill(json({ items, nextCursor: null }));
  });
  return writes;
}

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Every control shorter than a finger: a checkbox counts by the label around it. */
const small = (page: Page, within: string) =>
  page.evaluate(
    (root) =>
      [
        ...document.querySelectorAll<HTMLElement>(
          ["a", "button", "select", "input:not([type=checkbox])", "label.d-books-hit"]
            .map((x) => `${root} ${x}`)
            .join(","),
        ),
      ]
        .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
        .filter((el) => el.getBoundingClientRect().height < 44)
        .map((el) => `${el.tagName} ${el.className} ${el.textContent?.trim().slice(0, 30)}`),
    within,
  );

async function inTheme(page: Page, theme: "light" | "dark") {
  await page.addInitScript((t) => {
    window.localStorage.setItem("rt.theme.v1:last", t);
    window.localStorage.setItem("rt.theme.v1:user:u1", t);
  }, theme);
}

test.describe("VNext Books: Item setup (RTV-147)", () => {
  test("opens from its tab, filters from a count and sends a unit for the selected product", async ({
    page,
    appLocale,
  }) => {
    const [c, s] = [booksCopyFor(appLocale), setupCopyFor(appLocale)];
    const writes = await mockSetup(page);
    await page.goto("/next/books");
    await page
      .getByRole("navigation", { name: c.views })
      .getByRole("link", { name: c.tSetup, exact: true })
      .click();
    await expect(page).toHaveURL(/\/next\/books\/setup$/);
    await expect(page.getByText(s.needsApproval)).toBeVisible();
    await expect(page.getByText("COLA-CAN")).toBeVisible();

    await page.getByRole("link", { name: `${s.show(s.status.needs_decision)} (2)` }).click();
    await expect(page).toHaveURL(/status=needs_decision/);
    await expect(page.getByText("SUGAR-1KG")).toBeHidden();

    await page.getByLabel(s.selectRow("أرز بسمتي ٥ كجم")).check();
    await page.getByRole("button", { name: s.chooseUnit }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("textbox").fill(" قطعة ");
    await sheet.locator("button[type=submit]").click();
    await expect(sheet).toContainText(s.unitDone);
    expect(writes).toEqual([
      { path: "/products/unit", body: { productIds: [id(1)], unit: "قطعة" } },
    ]);
  });

  test("a platform admin approves creating after a confirm, then goes back to checking", async ({
    page,
    appLocale,
  }) => {
    const s = setupCopyFor(appLocale);
    const writes = await mockSetup(page, "check", true);
    await page.goto("/next/books/setup");
    const ask = page.getByRole("alertdialog");
    await page.getByRole("button", { name: s.approve }).click();
    expect(writes).toEqual([]);
    await ask.getByRole("button", { name: s.approve }).click();
    await expect(ask).toContainText(s.done.approve);
    await ask.locator("[data-cancel]").click();
    await expect(page.getByText(s.mode.create, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: s.backToCheck }).click();
    await expect(ask).toContainText(s.mayFinish);
    await ask.getByRole("button", { name: s.backToCheck }).click();
    await expect(ask).toContainText(s.done.check);
    expect(writes).toEqual([
      { path: "/creation-approval", body: { approved: true } },
      { path: "/mode", body: { mode: "check" } },
    ]);
  });

  test("no sideways scroll at 1440, 1024 and 390; every control is 44px at 390", async ({
    page,
    appLocale,
  }) => {
    const s = setupCopyFor(appLocale);
    await mockSetup(page);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/next/books/setup?status=needs_decision");
      await expect(page.getByText("COLA-CAN")).toBeVisible();
      expect(await sideways(page), `${w}px`).toBeLessThanOrEqual(0);
      if (w === 390) expect(await small(page, "#d-main")).toEqual([]);
    }
    await page.getByLabel(s.selectRow("أرز بسمتي ٥ كجم")).check();
    expect(await small(page, "#d-main"), "with a selection").toEqual([]);
    await page.getByRole("button", { name: s.chooseUnit }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    expect(await small(page, "[role=dialog]"), "the unit Sheet").toEqual([]);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
  });

  test("axe finds nothing, light and dark", async ({ page, appLocale }) => {
    const s = setupCopyFor(appLocale);
    await mockSetup(page);
    for (const theme of ["light", "dark"] as const) {
      await inTheme(page, theme);
      await page.goto("/next/books/setup");
      await expect(page.getByText("COLA-CAN")).toBeVisible();
      await expectNoAxeViolations(page, `books setup ${theme} ${appLocale}`);
      await page.getByLabel(s.selectRow("أرز بسمتي ٥ كجم")).check();
      await page.getByRole("button", { name: s.chooseUnit }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expectNoAxeViolations(page, `books setup unit ${theme} ${appLocale}`);
    }
  });

  test("review screenshots", async ({ page, appLocale }) => {
    test.skip(!SHOTS, "set BOOKS_SHOTS_DIR to write them");
    await mockSetup(page);
    for (const theme of ["light", "dark"] as const) {
      await inTheme(page, theme);
      for (const w of [1440, 768, 390]) {
        await page.setViewportSize({ width: w, height: 900 });
        await page.goto("/next/books/setup");
        await expect(page.getByText("COLA-CAN")).toBeVisible();
        await page.screenshot({
          path: `${SHOTS}/setup-${appLocale}-${theme}-${w}.png`,
          fullPage: true,
        });
      }
    }
  });
});
