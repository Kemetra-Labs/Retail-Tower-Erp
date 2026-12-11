import { copyFor } from "../../src/next/copy";
import { expectNoAxeViolations } from "./axe";
import { LONG_NAME, LONG_TENANT, STORE, mockRealisticApi, store } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1717: the VNext shell (`/next`) against real role contexts, in both locales. Mocked
 * Backend-Core (C-5). The shell is owner-only for now (owner decision 2026-12-05); every other role
 * must land on the legacy console, and the shared gate must keep session, rate-limit and zero-access
 * behavior exactly as the legacy shell has it.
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

const store2 = {
  ...store,
  id: "0190f000-0000-7000-8000-0000000005a2",
  code: "CFC-2000",
  name: "فرع المعادي",
};

interface Server {
  calls: string[];
  active: { id: string; name: string } | null;
}

/** Realistic API plus a stateful scope: POST/DELETE /context/store changes what /context/me answers. */
async function mockApp(page: Page, base: ReturnType<typeof ctx>): Promise<Server> {
  const server: Server = { calls: [], active: null };
  await mockRealisticApi(page, base);
  await page.route("**/api/v1/context/me", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...base, active_store: server.active }),
    }),
  );
  await page.route("**/api/v1/stores", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([store, store2]),
    }),
  );
  await page.route("**/api/v1/context/store", (r) => {
    const method = r.request().method();
    server.calls.push(method);
    if (method === "POST") {
      const id = (r.request().postDataJSON() as { store_id: string }).store_id;
      server.active = { id, name: id === store.id ? store.name : store2.name };
    } else {
      server.active = null;
    }
    return r.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  return server;
}

const nav = (page: Page, appLocale: "ar" | "en") =>
  page.getByRole("navigation", { name: copyFor(appLocale).workspaces });

test.describe("VNext shell: owner", () => {
  test("renders the shell, the eight workspaces and the right direction", async ({
    page,
    appLocale,
  }) => {
    const c = copyFor(appLocale);
    await mockApp(page, ctx("owner"));
    await page.goto("/next");
    await expect(page.getByRole("heading", { level: 1, name: c.today })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("dir", appLocale === "ar" ? "rtl" : "ltr");
    const links = nav(page, appLocale).getByRole("link");
    await expect(links).toHaveCount(8);
    await expect(nav(page, appLocale).getByRole("link", { name: c.today })).toHaveAttribute(
      "aria-current",
      "page",
    );
    // The organization and the person are named from the server context, not hard-coded.
    await expect(page.locator(".d-orgbtn")).toContainText(LONG_TENANT);
  });

  test("a workspace link navigates, marks itself current, and keeps the title and focus right", async ({
    page,
    appLocale,
  }) => {
    const c = copyFor(appLocale);
    await mockApp(page, ctx("owner"));
    await page.goto("/next");
    await nav(page, appLocale).getByRole("link", { name: c.books }).click();
    await expect(page).toHaveURL(/\/next\/books$/);
    await expect(page.getByRole("heading", { level: 1, name: c.books })).toBeVisible();
    await expect(page.locator("#d-main")).toBeFocused();
    await expect(page).toHaveTitle(new RegExp(c.books));
  });

  test("axe finds nothing on Today or the component library, light and dark", async ({
    page,
    appLocale,
  }) => {
    await mockApp(page, ctx("owner"));
    for (const theme of ["light", "dark"] as const) {
      // The signed-in user's own key wins over the pre-paint mirror, so seed both.
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const path of ["/next", "/next/components", "/next/stock"]) {
        await page.goto(path);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await expectNoAxeViolations(page, `${path} ${theme} ${appLocale}`);
      }
    }
  });

  test("no horizontal overflow at the approved widths; the frame changes shape, not content", async ({
    page,
  }) => {
    await mockApp(page, ctx("owner"));
    for (const [w, h] of [
      [1440, 900],
      [1280, 800],
      [1024, 768],
      [768, 1024],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/next/components");
      await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
      const m = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth,
        win: window.innerWidth,
        nav: getComputedStyle(document.querySelector(".d-nav") as Element).display,
        bottom: getComputedStyle(document.querySelector(".d-bottom") as Element).display,
      }));
      expect(m.win, `viewport ${w}`).toBe(w);
      expect(m.doc, `overflow at ${w}`).toBeLessThanOrEqual(w);
      if (w <= 760) {
        expect(m.bottom).toBe("grid");
        expect(m.nav).toBe("none");
      } else {
        expect(m.bottom).toBe("none");
        expect(m.nav).not.toBe("none");
      }
    }
  });

  test("phone: bottom bar pins four workspaces, More opens the rest and the account", async ({
    page,
    appLocale,
  }) => {
    const c = copyFor(appLocale);
    await mockApp(page, ctx("owner"));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/next");
    const bottom = page.getByRole("navigation", { name: c.navigation });
    await expect(bottom.getByRole("link")).toHaveCount(4);
    await bottom.getByRole("button", { name: c.more }).click();
    const sheet = page.getByRole("dialog", { name: c.more });
    await expect(sheet.getByRole("link", { name: c.books })).toBeVisible();
    await sheet.getByRole("button", { name: c.account }).click();
    await expect(page.getByRole("dialog", { name: c.account })).toBeVisible();
  });

  test("Ctrl K opens search by physical key; it finds a workspace and a console screen", async ({
    page,
    appLocale,
  }) => {
    const c = copyFor(appLocale);
    await mockApp(page, ctx("owner"));
    await page.goto("/next");
    // The shell loads on demand: wait for it before the first key.
    await expect(page.getByRole("heading", { level: 1, name: c.today })).toBeVisible();
    await page.keyboard.press("Control+KeyK");
    const dialog = page.getByRole("dialog", { name: c.search });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("textbox")).toBeFocused();
    await expect(page.locator(".d-app")).toHaveAttribute("inert", "");
    await dialog.getByRole("button", { name: c.books, exact: true }).click();
    await expect(page).toHaveURL(/\/next\/books$/);
    await expect(dialog).toBeHidden();
    await expect(page.locator(".d-app")).not.toHaveAttribute("inert", "");
  });

  test("Escape closes the scope popover and returns focus to the scope pill", async ({
    page,
    appLocale,
  }) => {
    const c = copyFor(appLocale);
    await mockApp(page, ctx("owner"));
    await page.goto("/next");
    await page.locator("#d-scope").click();
    await expect(page.getByRole("dialog", { name: c.scopeTitle })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: c.scopeTitle })).toBeHidden();
    await expect(page.locator("#d-scope")).toBeFocused();
  });

  test("scope: pick a store (server switch), see it announced, undo back to all stores", async ({
    page,
    appLocale,
  }) => {
    const c = copyFor(appLocale);
    const server = await mockApp(page, ctx("owner"));
    await page.goto("/next");
    await page.locator("#d-scope").click();
    await page
      .getByRole("dialog", { name: c.scopeTitle })
      .getByRole("button", { name: store2.name })
      .click();
    await expect(page.locator("#d-scope")).toContainText(store2.name);
    expect(server.calls).toEqual(["POST"]);
    await expect(page.getByRole("button", { name: new RegExp(c.undo) })).toBeVisible();
    await page.getByRole("button", { name: new RegExp(c.undo) }).click();
    await expect(page.locator("#d-scope")).toContainText(c.allStores);
    expect(server.calls).toEqual(["POST", "DELETE"]);
  });

  test("a store-limited owner is offered only the stores the server grants", async ({
    page,
    appLocale,
  }) => {
    const c = copyFor(appLocale);
    await mockApp(
      page,
      ctx("owner", {
        memberships: [
          membership("owner", { store_access_kind: "specific", accessible_store_ids: [STORE] }),
        ],
      }),
    );
    await page.goto("/next");
    await page.locator("#d-scope").click();
    const dialog = page.getByRole("dialog", { name: c.scopeTitle });
    await expect(dialog.getByRole("button", { name: store.name })).toBeVisible();
    await expect(dialog.getByRole("button", { name: store2.name })).toHaveCount(0);
  });

  test("unsaved work: changing scope asks Stay / Discard first; Stay makes no server call", async ({
    page,
    appLocale,
    t,
  }) => {
    const c = copyFor(appLocale);
    const server = await mockApp(page, ctx("owner"));
    await page.goto("/next/components");
    await page.locator("input").first().fill("draft");
    await page.locator("#d-scope").click();
    await page
      .getByRole("dialog", { name: c.scopeTitle })
      .getByRole("button", { name: store2.name })
      .click();
    const leave = page.getByRole("alertdialog");
    await expect(leave).toContainText(t("shell.leave.title"));
    await leave.getByRole("button", { name: t("shell.leave.stay") }).click();
    expect(server.calls).toEqual([]);
    await expect(page.locator("#d-scope")).toContainText(c.allStores);
  });

  test("account menu: language, theme and density apply at once and persist", async ({
    page,
    appLocale,
  }) => {
    const c = copyFor(appLocale);
    await mockApp(page, ctx("owner"));
    await page.goto("/next");
    await page.locator("#d-avatar").click();
    const menu = page.getByRole("dialog", { name: c.account });
    await menu
      .getByRole("group", { name: c.density })
      .getByRole("button", { name: c.compact })
      .click();
    await expect(page.locator("[data-ui=vnext]")).toHaveAttribute("data-density", "compact");
    await menu.getByRole("group", { name: c.theme }).getByRole("button", { name: c.dark }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const other = appLocale === "ar" ? "English" : "عربي";
    await menu
      .getByRole("group", { name: c.language })
      .getByRole("button", { name: other })
      .click();
    await expect(page.locator("html")).toHaveAttribute("dir", appLocale === "ar" ? "ltr" : "rtl");
    await page.reload();
    await expect(page.locator("[data-ui=vnext]")).toHaveAttribute("data-density", "compact");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });

  test("the sidebar folds to a rail with its choice remembered; names move to accessible names", async ({
    page,
    appLocale,
  }) => {
    const c = copyFor(appLocale);
    await mockApp(page, ctx("owner"));
    await page.goto("/next");
    await expect(page.locator(".d-app")).toHaveAttribute("data-nav", "full");
    await page.getByRole("button", { name: c.collapse }).click();
    await expect(page.locator(".d-app")).toHaveAttribute("data-nav", "rail");
    await expect(nav(page, appLocale).getByRole("link", { name: c.stock })).toBeVisible();
    // Rail tooltips sit outside the 80px rail, so the rail must not clip them (room for the whole rail).
    await expect(page.locator(".d-nav")).toHaveCSS("overflow-x", "visible");
    await page.reload();
    await expect(page.locator(".d-app")).toHaveAttribute("data-nav", "rail");
  });

  test("a platform admin who is an actual owner of the open organization is an owner", async ({
    page,
    appLocale,
  }) => {
    await mockApp(page, ctx("owner", { user: user({ is_platform_admin: true }) }));
    await page.goto("/next");
    await expect(nav(page, appLocale).getByRole("link")).toHaveCount(8);
  });

  // RT-1750 parity: classic renders a platform admin inside an organization as an owner
  // (RT-1468, roleCodeOf), so VNext does too; the server still decides every request.
  test("a platform admin inside an organization who is not a member sees the owner's VNext", async ({
    page,
    appLocale,
  }) => {
    await mockApp(page, ctx(null, { user: user({ is_platform_admin: true }), memberships: [] }));
    await page.goto("/next");
    await expect(page).toHaveURL(/\/next$/);
    await expect(nav(page, appLocale).getByRole("link")).toHaveCount(8);
  });

  test("the legacy console stays reachable from the account menu", async ({ page, appLocale }) => {
    const c = copyFor(appLocale);
    await mockApp(page, ctx("owner"));
    await page.goto("/next");
    await page.locator("#d-avatar").click();
    await page.getByRole("link", { name: c.openClassic }).click();
    // RT-1726 C6: the escape is /classic, so a later landing redirect can never bounce it back.
    await expect(page).toHaveURL(/localhost:4173\/classic$/);
    await expect(page.locator("[data-ui=vnext]")).toHaveCount(0);
    await expect(page.locator(".shell")).toBeVisible();
  });
});

test.describe("VNext shell: a role VNext does not admit stays on the legacy console", () => {
  for (const role of ["store_staff", "cashier"]) {
    test(`${role} is redirected from /next to the console`, async ({ page }) => {
      await mockApp(page, ctx(role));
      await page.goto("/next/books");
      await expect(page).toHaveURL(/localhost:4173\/$/);
      await expect(page.locator("[data-ui=vnext]")).toHaveCount(0);
      await expect(page.locator(".shell")).toBeVisible();
    });
  }

  test("a platform admin with no organization open is not shown VNext", async ({ page }) => {
    await mockApp(
      page,
      ctx(null, {
        user: user({ is_platform_admin: true }),
        active_tenant: null,
        memberships: [],
      }),
    );
    await page.goto("/next");
    await expect(page).toHaveURL(/\/platform/);
  });
});

test.describe("VNext shell: one gate, shared with the legacy shell", () => {
  test("a lost session goes to sign-in", async ({ page }) => {
    await page.route("**/api/v1/**", (r) =>
      r.fulfill({ status: 401, contentType: "application/json", body: "{}" }),
    );
    await page.goto("/next/books");
    await expect(page).toHaveURL(/\/signin/);
    await expect(page.locator("[data-ui=vnext]")).toHaveCount(0);
  });

  test("session recovery: an expired access token is refreshed once and the shell stays on the same address", async ({
    page,
    appLocale,
  }) => {
    const c = copyFor(appLocale);
    await mockApp(page, ctx("owner"));
    let expired = true;
    await page.route("**/api/v1/context/me", (r) => {
      if (!expired) return r.fallback();
      expired = false;
      return r.fulfill({ status: 401, contentType: "application/json", body: "{}" });
    });
    let refreshes = 0;
    await page.route("**/api/v1/auth/refresh", (r) => {
      refreshes++;
      return r.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });
    await page.goto("/next/books");
    await expect(page.getByRole("heading", { level: 1, name: c.books })).toBeVisible();
    await expect(page).toHaveURL(/\/next\/books$/);
    expect(refreshes).toBe(1);
  });

  test("scope isolation: a scope change drops what the old scope held on the page", async ({
    page,
    appLocale,
  }) => {
    const c = copyFor(appLocale);
    await mockApp(page, ctx("owner"));
    await page.goto("/next/components");
    const search = page.getByRole("searchbox");
    await search.fill("R-104");
    await expect(search).toHaveValue("R-104");
    await page.locator("#d-scope").click();
    await page
      .getByRole("dialog", { name: c.scopeTitle })
      .getByRole("button", { name: store2.name })
      .click();
    await expect(page.locator("#d-scope")).toContainText(store2.name);
    // The routed surface is keyed by scope: it remounted, so the search box is empty again.
    await expect(page.getByRole("searchbox")).toHaveValue("");
  });

  test("429 on the context read shows the rate-limit banner, never sign-in", async ({
    page,
    t,
  }) => {
    await page.route("**/api/v1/**", (r) =>
      r.fulfill({
        status: 429,
        headers: { "retry-after": "30" },
        contentType: "application/json",
        body: "{}",
      }),
    );
    await page.goto("/next");
    await expect(page.getByRole("status").first()).toBeVisible();
    await expect(page).toHaveURL(/\/next$/);
    await expect(page.locator("[data-ui=vnext]")).toHaveCount(0);
    expect(t("shell.nav.label").length).toBeGreaterThan(0);
  });

  test("zero memberships shows NoAccess, not the VNext frame", async ({ page }) => {
    await mockApp(page, ctx(null, { active_tenant: null, memberships: [] }));
    await page.goto("/next");
    await expect(page.locator("[data-ui=vnext]")).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });

  test("a rate-limited store list says so in the scope popover and the page stays", async ({
    page,
    appLocale,
  }) => {
    const c = copyFor(appLocale);
    await mockApp(page, ctx("owner"));
    await page.route("**/api/v1/stores", (r) =>
      r.fulfill({ status: 429, headers: { "retry-after": "20" }, body: "{}" }),
    );
    await page.goto("/next");
    await expect(page.getByRole("heading", { level: 1, name: c.today })).toBeVisible();
    await page.locator("#d-scope").click();
    const dialog = page.getByRole("dialog", { name: c.scopeTitle });
    await expect(dialog.getByText(c.scopeFailed)).toBeVisible();
    await expect(dialog.getByRole("button", { name: c.scopeRetry })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: c.today })).toBeVisible();
  });
});
