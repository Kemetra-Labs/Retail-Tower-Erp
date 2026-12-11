import { networkCopyFor } from "../../src/next/network/copy";
import { expectNoAxeViolations } from "./axe";
import { mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1797 (N4): the Team writes of the Stores & team workspace in the real built shell (owner
 * preview), against a mocked Backend-Core: invite with a role select and specific stores (the
 * classic body and an Idempotency-Key), edit role and store access, revoke behind a confirm that
 * names the person; axe on each sheet in light and dark; the sheets fit at 390. With
 * `NETWORK_SHOTS_DIR` set it writes the N4 frames (RT-1747 section 4). The invite outcome table,
 * the hierarchy mirror and the abort on an organization switch are proven in
 * tests/unit/vnext-network-team-write.test.tsx and tests/unit/invite-submit.test.ts.
 */
const SHOTS = process.env.NETWORK_SHOTS_DIR;
const S1 = "0190f000-0000-7000-8000-0000000000a1";
const S2 = "0190f000-0000-7000-8000-0000000000a2";
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const ctx = {
  user: {
    id: "u01",
    email: "owner@nile.test",
    display_name: "Mona Fathy",
    is_platform_admin: false,
  },
  active_tenant: { id: "t1", name: "Nile Mart" },
  active_store: null,
  active_role_code: "owner",
  memberships: [
    { tenant_id: "t1", tenant_name: "Nile Mart", role_code: "owner", store_access_kind: "all" },
  ],
};
const STORES = [
  { id: S1, code: "DT-01", name: "Downtown", timezone: "Africa/Cairo", is_active: true },
  { id: S2, code: "MA-02", name: "فرع المعادي", timezone: "Africa/Cairo", is_active: true },
];
const m = (id: string, name: string | null, role: string, extra: Record<string, unknown> = {}) => ({
  membership_id: `0190f000-0000-7000-8000-0000000001${id}`,
  user: { id: `u${id}`, email: `user${id}@nile.test`, display_name: name },
  role_code: role,
  store_access_kind: "all",
  accessible_store_ids: [],
  revoked_at: null,
  ...extra,
});
const MEMBERS = [
  m("01", "Mona Fathy", "owner"),
  m("03", "Laila Samir", "tenant_admin"),
  m("05", "Youssef Ali", "store_manager", {
    store_access_kind: "specific",
    accessible_store_ids: [S1],
  }),
  m("06", "سارة محمود", "store_staff", {
    store_access_kind: "specific",
    accessible_store_ids: [S2],
  }),
];
const YOUSSEF = MEMBERS[2]?.membership_id ?? "";

interface Write {
  method: string;
  url: string;
  body: unknown;
  key: string | undefined;
}

async function mockWrites(page: Page) {
  const writes: Write[] = [];
  await mockRealisticApi(page, ctx);
  await page.route("**/api/v1/stores", (r) => r.fulfill(json(STORES)));
  await page.route("**/api/v1/tenants/t1/members", (r) => r.fulfill(json(MEMBERS)));
  await page.route("**/api/v1/memberships/invite", (r) => {
    writes.push({
      method: "POST",
      url: r.request().url(),
      body: r.request().postDataJSON(),
      key: r.request().headers()["idempotency-key"],
    });
    return r.fulfill(json({ id: "inv1" }, 201));
  });
  await page.route(/\/api\/v1\/memberships\/[^/?]+$/, (r) => {
    // Routes registered later win: hand the invite on to its own route.
    if (r.request().url().endsWith("/invite")) return r.fallback();
    const method = r.request().method();
    writes.push({
      method,
      url: r.request().url(),
      body: method === "PATCH" ? r.request().postDataJSON() : undefined,
      key: undefined,
    });
    return method === "DELETE" ? r.fulfill({ status: 204 }) : r.fulfill(json({}));
  });
  return writes;
}

const BASE = "/next/network/team";

test.describe("VNext team writes (owner)", () => {
  test("invite with a role and specific stores: the classic body with a key", async ({
    page,
    appLocale,
  }) => {
    const c = networkCopyFor(appLocale);
    const writes = await mockWrites(page);
    await page.goto(BASE);
    await page.locator("#d-net-invite").click();
    const sheet = page.getByRole("dialog");
    await sheet.locator("input[type=email]").fill("new.cashier@nile.test");
    await sheet.locator("select").selectOption("store_staff");
    await sheet.locator("input[type=radio]").nth(1).check();
    await sheet.getByRole("checkbox").first().check();
    await sheet.locator("button[type=submit]").click();
    await expect(sheet).toHaveCount(0);
    await expect(
      page
        .locator("output.d-sr[aria-live]")
        .filter({ hasText: c.memberInvited("new.cashier@nile.test") }),
    ).toHaveCount(1);
    expect(writes).toEqual([
      expect.objectContaining({
        method: "POST",
        body: {
          email: "new.cashier@nile.test",
          role_code: "store_staff",
          store_access_kind: "specific",
          store_ids: [S1],
        },
        key: expect.stringMatching(/^[\x21-\x7E]{16,128}$/),
      }),
    ]);
  });

  test("edit role and store access from the inspector", async ({ page }) => {
    const writes = await mockWrites(page);
    await page.goto(`${BASE}?sel=${YOUSSEF}`);
    await page.locator("#d-net-medit").click();
    const sheet = page.getByRole("dialog");
    await sheet.locator("select").selectOption("tenant_admin");
    await sheet.locator("input[type=radio]").nth(0).check();
    await sheet.locator("button[type=submit]").click();
    await expect(sheet).toHaveCount(0);
    expect(writes).toEqual([
      expect.objectContaining({
        method: "PATCH",
        url: expect.stringContaining(YOUSSEF),
        body: { role_code: "tenant_admin", store_access_kind: "all" },
      }),
    ]);
  });

  test("revoke asks first, naming the person", async ({ page }) => {
    const writes = await mockWrites(page);
    await page.goto(`${BASE}?sel=${YOUSSEF}`);
    await page.locator("#d-net-revoke").click();
    const ask = page.getByRole("alertdialog");
    await expect(ask).toContainText("Youssef Ali");
    expect(writes).toHaveLength(0);
    await ask.locator(".d-btn--destructive").click();
    await expect(ask).toHaveCount(0);
    expect(writes).toEqual([
      expect.objectContaining({ method: "DELETE", url: expect.stringContaining(YOUSSEF) }),
    ]);
  });

  test("one's own row offers no edit", async ({ page, appLocale }) => {
    const c = networkCopyFor(appLocale);
    await mockWrites(page);
    await page.goto(`${BASE}?sel=${MEMBERS[0]?.membership_id}`);
    await expect(page.getByText(c.noSelfEdit)).toBeVisible();
    await expect(page.locator("#d-net-medit")).toHaveCount(0);
  });

  test("the sheets fit at 390 with 44px targets", async ({ page }) => {
    await mockWrites(page);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of [
      `${BASE}?panel=member-invite`,
      `${BASE}?sel=${YOUSSEF}&panel=member-edit`,
    ]) {
      await page.goto(path);
      const sheet = page.getByRole("dialog");
      await expect(sheet).toBeVisible();
      const wide = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(wide, `${path} no sideways scroll`).toBeLessThanOrEqual(390);
      const small = await sheet.evaluate((root) =>
        [...root.querySelectorAll<HTMLElement>("a, button, input, select")]
          .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
          .filter(
            (el) =>
              !(el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")),
          )
          .map((el) => ({ t: el.textContent?.trim(), h: el.getBoundingClientRect().height }))
          .filter((x) => x.h > 0 && x.h < 44),
      );
      expect(small, `${path} targets at 390`).toEqual([]);
    }
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing on the sheets, ${theme}`, async ({ page, appLocale }) => {
      await mockWrites(page);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u01", t);
      }, theme);
      for (const path of [
        `${BASE}?panel=member-invite`,
        `${BASE}?sel=${YOUSSEF}&panel=member-edit`,
      ]) {
        await page.goto(path);
        await expect(page.getByRole("dialog")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `team sheet ${path} ${theme} ${appLocale}`);
      }
      await page.goto(`${BASE}?sel=${YOUSSEF}`);
      await page.locator("#d-net-revoke").click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await expectNoAxeViolations(page, `team revoke confirm ${theme} ${appLocale}`);
    });
  }
});

test("review screenshots: the N4 team sheets", async ({ page, appLocale }) => {
  test.skip(!SHOTS, "NETWORK_SHOTS_DIR not set");
  test.setTimeout(600_000);
  await mockWrites(page);
  for (const theme of ["light", "dark"] as const) {
    await page.goto(BASE);
    await page.evaluate((t) => window.localStorage.setItem("rt.theme.v1:user:u01", t), theme);
    for (const [w, h] of [
      [1280, 800],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      const shot = (name: string) =>
        page.screenshot({ path: `${SHOTS}/network-${name}-${w}-${theme}-${appLocale}.png` });
      await page.goto(`${BASE}?panel=member-invite`);
      const sheet = page.getByRole("dialog");
      await expect(sheet).toBeVisible();
      await sheet.locator("input[type=radio]").nth(1).check();
      // Let the radio's checked transition finish before the frame.
      await page.waitForTimeout(400);
      await shot("member-invite");
      await page.goto(`${BASE}?sel=${YOUSSEF}&panel=member-edit`);
      await expect(page.getByRole("dialog")).toBeVisible();
      await shot("member-edit");
      await page.goto(`${BASE}?sel=${YOUSSEF}`);
      await page.locator("#d-net-revoke").click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await shot("member-revoke");
    }
  }
});
