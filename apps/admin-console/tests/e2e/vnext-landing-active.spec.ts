import { copyFor } from "../../src/next/copy";
import { LONG_NAME, LONG_TENANT, mockRealisticApi } from "./compact-shell-data";
import { type LocaleFixtures, type Page, expect, overviewHeading, test } from "./fixtures";

/**
 * RT-1726, activated landing; since the RT-1750 cutover (owner go 2026-12-11) this is the SHIPPED
 * build on :4174: owner, tenant_admin and store_manager are admitted and land on `/next`. (The main
 * e2e build on :4173 is a test-only copy with landing off, vite.landing-test.config.ts.) It covers
 * what unit tests cannot: the redirect in the real router, the sign-in return path, the tenant
 * chooser, deep links, the loop guard and `/classic`.
 */
test.use({ baseURL: "http://localhost:4174" });

const user = (over: object = {}) => ({
  id: "u1",
  email: "mohamed.abdelrahman@northstar-retail.eg",
  display_name: LONG_NAME,
  is_platform_admin: false,
  ...over,
});
const membership = (tenant: string, role: string) => ({
  tenant_id: tenant,
  tenant_name: tenant === "t1" ? LONG_TENANT : "Helios Markets",
  role_code: role,
  store_access_kind: "all",
});
const ctx = (role: string | null, over: object = {}) => ({
  user: user(),
  active_tenant: { id: "t1", name: LONG_TENANT },
  active_store: null,
  active_role_code: role,
  memberships: role ? [membership("t1", role)] : [],
  ...over,
});

const atRoot = /localhost:4174\/$/;
const vnext = (page: Page) => page.locator("[data-ui=vnext]");

test.describe("activated landing, every console role", () => {
  for (const role of ["owner", "tenant_admin", "store_manager"]) {
    test(`${role} opening / or /alerts lands in VNext Today, once`, async ({ page }) => {
      await mockRealisticApi(page, ctx(role));
      await page.goto("/");
      await expect(page).toHaveURL(/\/next$/);
      await expect(vnext(page)).toBeVisible();
      await page.goto("/alerts");
      await expect(page).toHaveURL(/\/next$/);
      await expect(vnext(page)).toBeVisible();
    });
  }

  for (const role of ["cashier"]) {
    test(`${role} is admitted nowhere new: / and /alerts stay legacy, /next returns to / and stays`, async ({
      page,
    }) => {
      await mockRealisticApi(page, ctx(role));
      await page.goto("/");
      await expect(page).toHaveURL(atRoot);
      await expect(page.locator(".shell")).toBeVisible();
      await page.goto("/alerts");
      await expect(page).toHaveURL(/\/alerts$/);
      await page.goto("/next");
      await expect(page).toHaveURL(atRoot);
      await expect(page.locator(".shell")).toBeVisible();
      await expect(vnext(page)).toHaveCount(0);
      // No loop: the page stays put.
      await page.waitForTimeout(500);
      await expect(page).toHaveURL(atRoot);
    });
  }

  // RT-1750 parity: classic shows a platform admin inside an organization the owner's console
  // (RT-1468), so VNext admits and lands them the same way.
  test("a platform admin who is not a member lands on /next as the owner classic showed", async ({
    page,
  }) => {
    await mockRealisticApi(page, ctx(null, { user: user({ is_platform_admin: true }) }));
    await page.goto("/");
    await expect(page).toHaveURL(/\/next$/);
    await expect(vnext(page)).toBeVisible();
  });

  test("deep links and /classic are never redirected for the owner", async ({ page }) => {
    await mockRealisticApi(page, ctx("owner"));
    for (const path of [
      "/classic",
      "/audit",
      "/shift-closes",
      "/offers/new",
      "/devices/download-pos",
    ]) {
      await page.goto(path);
      await expect(page).toHaveURL(new RegExp(`${path.replace("/", "\\/")}$`));
      await expect(page.locator(".shell")).toBeVisible();
      await expect(vnext(page)).toHaveCount(0);
    }
  });

  test("rollback: from VNext the account menu opens the legacy Overview and it stays", async ({
    page,
    appLocale,
    t,
  }) => {
    await mockRealisticApi(page, ctx("owner"));
    await page.goto("/");
    await expect(vnext(page)).toBeVisible();
    await page.locator("#d-avatar").click();
    await page.getByRole("link", { name: copyFor(appLocale).openClassic }).click();
    await expect(page).toHaveURL(/\/classic$/);
    await expect(overviewHeading(page, t)).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(/\/classic$/);
  });
});

test.describe("sign-in return path and tenant switch with landing on", () => {
  const t1 = { tenant_id: "t1", tenant_name: LONG_TENANT };
  const t2 = { tenant_id: "t2", tenant_name: "Helios Markets" };

  /** Signed out until sign-in; the server context follows the tenant the person selects. */
  async function mockSession(
    page: Page,
    memberships: Array<{ tenant_id: string; tenant_name: string; role_code: string }>,
    autoSelect: boolean,
  ): Promise<void> {
    let signedIn = false;
    let active: { id: string; name: string } | null = autoSelect
      ? { id: memberships[0].tenant_id, name: memberships[0].tenant_name }
      : null;
    const current = () => {
      const m = memberships.find((x) => x.tenant_id === active?.id);
      return {
        user: user(),
        active_tenant: active,
        active_store: null,
        active_role_code: m?.role_code ?? null,
        memberships: memberships.map((x) => ({ ...x, store_access_kind: "all" })),
      };
    };
    await mockRealisticApi(page, current());
    await page.route("**/api/v1/auth/refresh", (r) => r.fulfill({ status: 401, json: {} }));
    await page.route("**/api/v1/context/me", (r) =>
      signedIn
        ? r.fulfill({ status: 200, json: current() })
        : r.fulfill({ status: 401, json: { error: { code: "unauthorized" } } }),
    );
    await page.route("**/api/v1/auth/signin", (r) => {
      signedIn = true;
      return r.fulfill({ status: 200, json: { user: { id: "u1" }, memberships } });
    });
    await page.route("**/api/v1/context/tenant", async (r) => {
      const body = r.request().postDataJSON() as { tenant_id: string };
      const m = memberships.find((x) => x.tenant_id === body.tenant_id);
      active = m ? { id: m.tenant_id, name: m.tenant_name } : null;
      await r.fulfill({ status: 200, json: current() });
    });
  }

  async function signIn(page: Page, t: LocaleFixtures["t"]): Promise<void> {
    await page.getByLabel(t("auth.signIn.email.label")).fill("amal@northstar.eg");
    await page.getByLabel(t("auth.signIn.password.label"), { exact: true }).fill("password1");
    await page.getByRole("button", { name: t("auth.signIn.submit") }).click();
  }

  test("a signed-out owner who opens /alerts signs in and lands in VNext, not on a loop", async ({
    page,
    t,
  }) => {
    await mockSession(page, [{ ...t1, role_code: "owner" }], true);
    await page.goto("/alerts");
    await expect(page).toHaveURL(/\/signin$/);
    await signIn(page, t);
    await expect(page).toHaveURL(/\/next$/);
    await expect(vnext(page)).toBeVisible();
  });

  test("a signed-out owner who opens a deep link returns to it, not to VNext", async ({
    page,
    t,
  }) => {
    await mockSession(page, [{ ...t1, role_code: "owner" }], true);
    await page.goto("/audit?actor=u1#top");
    await expect(page).toHaveURL(/\/signin$/);
    await signIn(page, t);
    await expect(page).toHaveURL(/\/audit\?actor=u1#top$/);
    await expect(vnext(page)).toHaveCount(0);
  });

  test("a signed-out cashier who opens /alerts signs in and returns to /alerts", async ({
    page,
    t,
  }) => {
    await mockSession(page, [{ ...t1, role_code: "cashier" }], true);
    await page.goto("/alerts");
    await signIn(page, t);
    await expect(page).toHaveURL(/\/alerts$/);
    await expect(vnext(page)).toHaveCount(0);
  });

  test("tenant chooser: the tenant where the person is owner lands in VNext, the cashier one stays legacy", async ({
    page,
    t,
  }) => {
    await mockSession(
      page,
      [
        { ...t1, role_code: "owner" },
        { ...t2, role_code: "cashier" },
      ],
      false,
    );
    await page.goto("/");
    await signIn(page, t);
    await expect(page.getByRole("heading", { name: t("shell.gate.title") })).toBeVisible();
    await expect(page).toHaveURL(atRoot);

    // The tenant where they are a cashier: legacy console, no redirect, no loop.
    await page.getByRole("button", { name: /Helios Markets/ }).click();
    await expect(page.locator(".shell")).toBeVisible();
    await expect(page).toHaveURL(atRoot);
    await expect(vnext(page)).toHaveCount(0);
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(atRoot);
  });

  test("tenant chooser: choosing the owner tenant lands in VNext", async ({ page, t }) => {
    await mockSession(
      page,
      [
        { ...t1, role_code: "owner" },
        { ...t2, role_code: "tenant_admin" },
      ],
      false,
    );
    await page.goto("/");
    await signIn(page, t);
    await expect(page.getByRole("heading", { name: t("shell.gate.title") })).toBeVisible();
    await page.getByRole("button", { name: new RegExp(LONG_TENANT) }).click();
    await expect(page).toHaveURL(/\/next$/);
    await expect(vnext(page)).toBeVisible();
  });
});
