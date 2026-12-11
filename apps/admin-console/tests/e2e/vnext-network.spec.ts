import { networkCopyFor } from "../../src/next/network/copy";
import { expectNoAxeViolations } from "./axe";
import { mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1779 (N1): the Stores & team workspace in the real built shell (owner preview), against a mocked
 * Backend-Core with the RT-1747 synthetic fixtures (tenant "Nile Mart", 4 stores, 8 members): the
 * Stores view and its inspector, a Store page, the Team view grouped by role, and a store that is
 * not available; no sideways scroll and 44px targets at 390; axe in light and dark. With
 * `NETWORK_SHOTS_DIR` set it also writes the rendered previews (RT-1747 D13, AC2) at 1440, 1280,
 * 1024, 768 and 390, light and dark, per locale. Other roles are proven in
 * tests/unit/vnext-network.test.tsx: the preview is owner-only.
 */
const SHOTS = process.env.NETWORK_SHOTS_DIR;
const S1 = "0190f000-0000-7000-8000-0000000000a1";
const S2 = "0190f000-0000-7000-8000-0000000000a2";
const S3 = "0190f000-0000-7000-8000-0000000000a3";
const S4 = "0190f000-0000-7000-8000-0000000000a4";
const GONE = "0190f000-0000-7000-8000-0000000000ee";
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const ctx = {
  user: {
    id: "u1",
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
  { id: S3, code: "RY-03", name: "Riyadh Gallery", timezone: "Asia/Riyadh", is_active: true },
  { id: S4, code: "AP-04", name: "Airport Kiosk", timezone: "Africa/Cairo", is_active: false },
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
  m("02", "Hany Adel", "owner"),
  m("03", "Laila Samir", "tenant_admin"),
  m("04", "Omar Nabil", "tenant_admin", {
    store_access_kind: "specific",
    accessible_store_ids: [S1, S2],
  }),
  m("05", "Youssef Ali", "store_manager", {
    store_access_kind: "specific",
    accessible_store_ids: [S1],
  }),
  m("06", "سارة محمود", "store_manager", {
    store_access_kind: "specific",
    accessible_store_ids: [S2],
  }),
  m("07", null, "store_staff", { store_access_kind: "specific", accessible_store_ids: [S3] }),
  m("08", "Old Account", "legacy_auditor", { revoked_at: "2026-11-30T10:00:00Z" }),
];

async function mockNetwork(page: Page) {
  const calls: string[] = [];
  page.on("request", (r) => {
    if (/\/api\/v1\/(stores|tenants)/.test(r.url())) calls.push(`${r.method()} ${r.url()}`);
  });
  await mockRealisticApi(page, ctx);
  await page.route("**/api/v1/stores", (r) => r.fulfill(json(STORES)));
  await page.route(/\/api\/v1\/stores\/[^/?]+$/, (r) => {
    const id = r.request().url().split("/").pop() ?? "";
    const s = STORES.find((x) => x.id === id);
    return r.fulfill(
      s ? json(s) : json({ error: { code: "not_found", request_id: "req-404" } }, 404),
    );
  });
  await page.route("**/api/v1/tenants/t1/members", (r) => r.fulfill(json(MEMBERS)));
  return calls;
}

const BASE = "/next/network";
const SIZES = [
  [1440, 900],
  [1280, 800],
  [1024, 768],
  [768, 1024],
  [390, 844],
] as const;

test.describe("VNext Stores & team (owner)", () => {
  test("Stores: roster, band, filter and inspector; the store page", async ({
    page,
    appLocale,
  }) => {
    const c = networkCopyFor(appLocale);
    const calls = await mockNetwork(page);
    await page.goto(BASE);
    await expect(page.locator(`a[href="${BASE}/stores"]`)).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("table").getByRole("link", { name: "فرع المعادي" })).toBeVisible();
    await expect(page.getByLabel(c.storesSummary)).toContainText(c.activeCount(3));
    await page.getByRole("searchbox").fill("ry-0");
    const table = page.getByRole("table", { name: c.tStores });
    await expect(table.getByRole("link", { name: "Downtown" })).toHaveCount(0);
    await table.getByRole("link", { name: "Riyadh Gallery" }).click();
    await expect(page).toHaveURL(new RegExp(`sel=${S3}`));
    const insp = page.getByRole("complementary");
    await expect(insp.getByText("Asia/Riyadh")).toBeVisible();
    await insp.getByRole("link", { name: c.openStorePage }).click();
    await expect(page).toHaveURL(new RegExp(`${BASE}/stores/${S3}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Riyadh Gallery" })).toBeVisible();
    // One roster read and one detail read; the filter and the inspector read nothing.
    expect(calls.filter((x) => x.endsWith("/api/v1/stores"))).toHaveLength(1);
    expect(calls.filter((x) => x.endsWith(`/api/v1/stores/${S3}`))).toHaveLength(1);
  });

  test("a store that is not available says so", async ({ page, appLocale }) => {
    const c = networkCopyFor(appLocale);
    await mockNetwork(page);
    await page.goto(`${BASE}/stores/${GONE}`);
    await expect(page.getByText(c.storeNotAvailable)).toBeVisible();
  });

  test("Team: grouped by role, the inspector names the member's stores", async ({
    page,
    appLocale,
  }) => {
    const c = networkCopyFor(appLocale);
    await mockNetwork(page);
    await page.goto(`${BASE}/team`);
    await expect(page.getByLabel(c.membersSummary)).toContainText(c.membersCount(8));
    await expect(page.getByText("legacy_auditor")).toHaveCount(0);
    await page.getByRole("link", { name: /Omar Nabil/ }).click();
    const insp = page.getByRole("complementary");
    await expect(insp.getByText("فرع المعادي")).toBeVisible();
    await expect(insp.getByText("Downtown")).toBeVisible();
  });

  test("no sideways scroll, and 44px targets at 390", async ({ page }) => {
    await mockNetwork(page);
    for (const [w, h] of SIZES) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of [BASE, `${BASE}?sel=${S2}`, `${BASE}/stores/${S2}`, `${BASE}/team`]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(over, `${path} at ${w}px`).toBeLessThanOrEqual(0);
        if (w === 390) {
          const small = await page.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>("main a, main button, main input")]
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
      await mockNetwork(page);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const path of [
        BASE,
        `${BASE}?sel=${S2}`,
        `${BASE}/stores/${S2}`,
        `${BASE}/team`,
        `${BASE}/team?sel=${MEMBERS[3]?.membership_id}`,
      ]) {
        await page.goto(path);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `network ${path} ${theme} ${appLocale}`);
      }
    });
  }
});

test("review screenshots: Stores & team at 1440, 1280, 1024, 768 and 390", async ({
  page,
  appLocale,
}) => {
  test.skip(!SHOTS, "NETWORK_SHOTS_DIR not set");
  test.setTimeout(600_000);
  await mockNetwork(page);
  for (const theme of ["light", "dark"] as const) {
    await page.goto(BASE);
    await page.evaluate((t) => window.localStorage.setItem("rt.theme.v1:user:u1", t), theme);
    for (const [w, h] of SIZES) {
      await page.setViewportSize({ width: w, height: h });
      for (const [name, path] of [
        ["stores", BASE],
        ["store-inspector", `${BASE}?sel=${S2}`],
        ["store-page", `${BASE}/stores/${S2}`],
        ["store-missing", `${BASE}/stores/${GONE}`],
        ["team", `${BASE}/team`],
        ["team-inspector", `${BASE}/team?sel=${MEMBERS[3]?.membership_id}`],
      ] as const) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        await page.screenshot({
          path: `${SHOTS}/network-${name}-${w}-${theme}-${appLocale}.png`,
          fullPage: true,
        });
      }
    }
  }
});
