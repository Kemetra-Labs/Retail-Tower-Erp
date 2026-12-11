import { copyFor } from "../../src/next/copy";
import { expectNoAxeViolations } from "./axe";
import { LONG_NAME, LONG_TENANT, STORE, mockRealisticApi, store } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1726: landing, redirects, /classic, the scope label and the audit entry, in the real shell, in
 * both locales (Backend-Core mocked, C-5). This runs on the main e2e build, a test-only copy with the
 * automatic landing OFF (vite.landing-test.config.ts), so `/` and `/alerts` stay on the legacy
 * console here; the shipped landing (on for every console role since the RT-1750 cutover) is proven
 * by tests/e2e/vnext-landing-active.spec.ts and tests/unit/landing-gate.test.tsx.
 */
const user = (over: object = {}) => ({
  id: "u1",
  email: "mohamed.abdelrahman@northstar-retail.eg",
  display_name: LONG_NAME,
  is_platform_admin: false,
  ...over,
});
const membership = (role: string, extra: object = {}) => ({
  tenant_id: "t1",
  tenant_name: LONG_TENANT,
  role_code: role,
  store_access_kind: "all",
  ...extra,
});
const ctx = (role: string | null, over: object = {}) => ({
  user: user(),
  active_tenant: { id: "t1", name: LONG_TENANT },
  active_store: null,
  active_role_code: role,
  memberships: role ? [membership(role)] : [],
  ...over,
});
const limited = (role: string) =>
  ctx(role, {
    memberships: [
      membership(role, {
        store_access_kind: "specific",
        accessible_store_ids: [STORE, "0190f000-0000-7000-8000-0000000005a2"],
      }),
    ],
  });

async function mockApp(page: Page, base: ReturnType<typeof ctx>): Promise<void> {
  await mockRealisticApi(page, base);
  await page.route("**/api/v1/stores", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([store, { ...store, id: "0190f000-0000-7000-8000-0000000005a2" }]),
    }),
  );
}

const atRoot = /localhost:4173\/$/;

test.describe("landing off (test-only build): nobody is redirected into VNext", () => {
  const roles: Array<[string, ReturnType<typeof ctx>]> = [
    ["owner", ctx("owner")],
    ["tenant_admin", ctx("tenant_admin")],
    ["store_manager", ctx("store_manager")],
    ["cashier", ctx("cashier")],
    ["platform admin, not a member", ctx(null, { user: user({ is_platform_admin: true }) })],
  ];
  for (const [name, c] of roles) {
    test(`${name}: / and /alerts stay on the legacy console, /classic renders it`, async ({
      page,
    }) => {
      await mockApp(page, c);
      await page.goto("/");
      await expect(page.locator(".shell")).toBeVisible();
      await expect(page).toHaveURL(atRoot);
      await page.goto("/alerts");
      await expect(page.locator(".shell")).toBeVisible();
      await expect(page).toHaveURL(/\/alerts$/);
      await page.goto("/classic");
      await expect(page.locator(".shell")).toBeVisible();
      await expect(page).toHaveURL(/\/classic$/);
      await expect(page.locator("[data-ui=vnext]")).toHaveCount(0);
    });
  }

  test("console roles are admitted to /next (RT-1750); a cashier is sent to / once, and stays", async ({
    page,
  }) => {
    for (const role of ["owner", "tenant_admin", "store_manager"]) {
      await page.unroute("**/api/v1/context/me");
      await mockApp(page, ctx(role));
      await page.goto("/next");
      await expect(page.locator("[data-ui=vnext]")).toBeVisible();
    }
    for (const role of ["cashier"]) {
      await page.unroute("**/api/v1/context/me");
      await mockApp(page, ctx(role));
      await page.goto("/next");
      await expect(page).toHaveURL(atRoot);
      await expect(page.locator(".shell")).toBeVisible();
      await expect(page.locator("[data-ui=vnext]")).toHaveCount(0);
    }
  });
});

test.describe("scope label for a store-limited member", () => {
  test("legacy header: tenant admin reads My stores · N, an all-store admin reads All stores", async ({
    page,
    t,
  }) => {
    await mockApp(page, limited("tenant_admin"));
    await page.goto("/");
    const current = page.locator(".scope__current");
    await expect(current).toHaveText(t("shell.scope.myStoresCount", { n: "2" }));
    await expect(current).not.toContainText(t("shell.scope.allStores"));
    await page.unroute("**/api/v1/context/me");
    await mockApp(page, ctx("tenant_admin"));
    await page.goto("/");
    await expect(page.locator(".scope__current")).toHaveText(t("shell.scope.allStores"));
  });

  test("VNext pill: a store-limited owner reads «My stores · N» in the pill and the page line", async ({
    page,
    appLocale,
  }) => {
    const c = copyFor(appLocale);
    await mockApp(page, limited("owner"));
    await page.goto("/next");
    const pill = page.locator("#d-scope");
    await expect(pill).toContainText(c.myStores);
    await expect(pill.locator(".d-scope__n")).toContainText("2");
    await expect(pill).not.toContainText(c.allStores);
    await expect(page.locator(".d-scopenote")).toContainText(c.myStores);
    await pill.click();
    await expect(
      page
        .getByRole("dialog", { name: c.scopeTitle })
        .getByRole("button", { name: `${c.myStores} — ${c.storesCount(2)}` }),
    ).toBeVisible();
  });
});

test.describe("audit entry follows the RT-1720 rule", () => {
  test("a store-limited tenant admin has no Audit link; an all-store one, the owner and a platform admin do", async ({
    page,
    t,
  }) => {
    const audit = (p: Page) =>
      p.getByRole("navigation", { name: t("shell.nav.label") }).locator('a[href="/audit"]');
    const label = t("shell.nav.audit");
    await mockApp(page, limited("tenant_admin"));
    await page.goto("/");
    await expect(page.locator(".shell")).toBeVisible();
    await expect(audit(page)).toHaveCount(0);
    for (const c of [
      ctx("tenant_admin"),
      ctx("owner"),
      ctx(null, { user: user({ is_platform_admin: true }) }),
    ]) {
      await page.unroute("**/api/v1/context/me");
      await mockApp(page, c);
      await page.goto("/");
      await expect(audit(page), label).toHaveCount(1);
    }
  });
});

test.describe("Ctrl K quick actions", () => {
  test("Quick actions, Workspaces, Screens in that order; a quick action opens its screen", async ({
    page,
    appLocale,
  }) => {
    const c = copyFor(appLocale);
    await mockApp(page, ctx("owner"));
    await page.goto("/next");
    await expect(page.getByRole("heading", { level: 1, name: c.today })).toBeVisible();
    await page.keyboard.press("Control+KeyK");
    const dialog = page.getByRole("dialog", { name: c.search });
    const headings = dialog.locator(".d-cmd__list .d-pop__h");
    await expect(headings).toHaveText([c.cmdQuick, c.cmdSpaces, c.cmdScreens]);
    const quick = dialog.locator(".d-cmd__list .d-opt").first();
    await quick.click();
    // RT-1750: the classic daily report is retired; its address opens VNext Insights › By day.
    await expect(page).toHaveURL(/\/next\/insights\/daily$/);
  });

  test("the grouped palette has no axe violations, light and dark, with and without a query", async ({
    page,
    appLocale,
  }) => {
    const c = copyFor(appLocale);
    await mockApp(page, ctx("owner"));
    for (const theme of ["light", "dark"] as const) {
      await page.addInitScript((th) => {
        window.localStorage.setItem("rt.theme.v1:last", th);
        window.localStorage.setItem("rt.theme.v1:user:u1", th);
      }, theme);
      await page.goto("/next");
      await expect(page.getByRole("heading", { level: 1, name: c.today })).toBeVisible();
      await page.keyboard.press("Control+KeyK");
      const dialog = page.getByRole("dialog", { name: c.search });
      await expect(dialog.locator(".d-pop__h").first()).toBeVisible();
      await expectNoAxeViolations(page, `palette ${theme} ${appLocale}`);
      await dialog.getByRole("textbox").fill("a");
      await expectNoAxeViolations(page, `palette query ${theme} ${appLocale}`);
    }
  });
});
