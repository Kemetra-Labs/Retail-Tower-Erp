import { networkCopyFor } from "../../src/next/network/copy";
import { expectNoAxeViolations } from "./axe";
import { mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1796 (N3): the store writes of the Stores & team workspace in the real built shell (owner
 * preview), against a mocked Backend-Core: create a store and land on its page, the time-zone sheet
 * with its impact review (the three fields sent together only after the box is ticked), suspend with
 * a confirm that names the store; axe on each sheet in light and dark; the sheets fit at 390. With
 * `NETWORK_SHOTS_DIR` set it writes the N3 frames (RT-1747 section 4: the write frames come with
 * their slice). Roles and failure answers are proven in tests/unit/vnext-network-stores-write.test.tsx.
 */
const SHOTS = process.env.NETWORK_SHOTS_DIR;
const S1 = "0190f000-0000-7000-8000-0000000000a1";
const S2 = "0190f000-0000-7000-8000-0000000000a2";
const NEW = "0190f000-0000-7000-8000-0000000000a9";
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
];
const PREVIEW = {
  store_id: S1,
  current_timezone: "Africa/Cairo",
  proposed_timezone: "Asia/Riyadh",
  no_op: false,
  now: "2026-12-11T21:30:00Z",
  utc_offset_minutes_current: 120,
  utc_offset_minutes_proposed: 180,
  business_date_current: "2026-12-11",
  business_date_proposed: "2026-12-12",
  business_date_changes_now: true,
  open_shift_count: 0,
  blockers: [],
};

async function mockWrites(page: Page) {
  const writes: { method: string; url: string; body: unknown }[] = [];
  const roster = [...STORES];
  await mockRealisticApi(page, ctx);
  await page.route("**/api/v1/stores", (r) => {
    if (r.request().method() === "POST") {
      const body = r.request().postDataJSON() as Record<string, string>;
      writes.push({ method: "POST", url: r.request().url(), body });
      const made = { id: NEW, is_active: true, ...body };
      roster.push(made as (typeof roster)[number]);
      return r.fulfill(json(made, 201));
    }
    return r.fulfill(json(roster));
  });
  await page.route(/\/api\/v1\/stores\/[^/?]+\/timezone-change-preview/, (r) =>
    r.fulfill(json(PREVIEW)),
  );
  await page.route(/\/api\/v1\/stores\/[^/?]+$/, (r) => {
    const id = r.request().url().split("/").pop() ?? "";
    const s = roster.find((x) => x.id === id);
    if (r.request().method() === "PATCH") {
      const body = r.request().postDataJSON() as Record<string, unknown>;
      writes.push({ method: "PATCH", url: r.request().url(), body });
      return r.fulfill(json({ ...s, ...body }));
    }
    return r.fulfill(s ? json(s) : json({ error: { code: "not_found" } }, 404));
  });
  return writes;
}

const BASE = "/next/network";

test.describe("VNext store writes (owner)", () => {
  test("create a store, then land on its page", async ({ page, appLocale }) => {
    const c = networkCopyFor(appLocale);
    const writes = await mockWrites(page);
    await page.goto(`${BASE}/stores`);
    await page.getByRole("button", { name: c.newStore }).click();
    const sheet = page.getByRole("dialog");
    await sheet.locator("input").nth(0).fill("Heliopolis");
    await sheet.locator("input").nth(1).fill("HE-05");
    await sheet.locator("button[type=submit]").click();
    await expect(page).toHaveURL(new RegExp(`${BASE}/stores/${NEW}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Heliopolis" })).toBeVisible();
    expect(writes).toEqual([
      expect.objectContaining({
        method: "POST",
        body: { name: "Heliopolis", code: "HE-05", timezone: "Africa/Cairo" },
      }),
    ]);
  });

  test("change the time zone only after the impact review", async ({ page, appLocale }) => {
    const c = networkCopyFor(appLocale);
    const writes = await mockWrites(page);
    await page.goto(`${BASE}/stores/${S1}`);
    await page.getByRole("button", { name: c.changeZone }).click();
    const sheet = page.getByRole("dialog");
    await sheet.locator("select").selectOption("Asia/Riyadh");
    const submit = sheet.locator("button[type=submit]");
    await expect(sheet.getByRole("checkbox")).toBeVisible();
    await expect(submit).toBeDisabled();
    await sheet.getByRole("checkbox").check();
    await submit.click();
    await expect(sheet).toHaveCount(0);
    expect(writes).toEqual([
      expect.objectContaining({
        method: "PATCH",
        body: {
          timezone: "Asia/Riyadh",
          expected_current_timezone: "Africa/Cairo",
          timezone_impact_reviewed: true,
        },
      }),
    ]);
  });

  test("the pricing block explains itself and offers no review (RTV-20 B6)", async ({
    page,
    appLocale,
  }) => {
    const writes = await mockWrites(page);
    await page.route(/\/api\/v1\/stores\/[^/?]+\/timezone-change-preview/, (r) =>
      r.fulfill(json({ ...PREVIEW, pricing_authority_blocks_change: true, can_apply: false })),
    );
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`${BASE}/stores/${S1}?panel=store-timezone`);
      const sheet = page.getByRole("dialog");
      await sheet.locator("select").selectOption("Asia/Riyadh");
      await expect(sheet.locator(".d-net-impact-block")).toContainText("Retail Tower");
      await expect(sheet.getByRole("checkbox")).toHaveCount(0);
      await expect(sheet.locator("button[type=submit]")).toBeDisabled();
      await expectNoAxeViolations(page, `zone sheet, pricing block, ${width} ${appLocale}`);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/zone-block-${appLocale}-${width}.png` });
    }
    expect(writes).toEqual([]);
  });

  test("suspend asks first, naming the store", async ({ page }) => {
    const writes = await mockWrites(page);
    await page.goto(`${BASE}/stores/${S2}`);
    await page.locator("#d-net-status").click();
    const ask = page.getByRole("alertdialog");
    await expect(ask).toContainText("فرع المعادي");
    expect(writes).toHaveLength(0);
    await ask.locator(".d-btn--destructive").click();
    await expect(ask).toHaveCount(0);
    expect(writes).toEqual([
      expect.objectContaining({ method: "PATCH", body: { is_active: false } }),
    ]);
  });

  test("the sheets fit at 390 with 44px targets", async ({ page }) => {
    await mockWrites(page);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of [
      `${BASE}/stores?panel=store-new`,
      `${BASE}/stores/${S1}?panel=store-edit`,
      `${BASE}/stores/${S1}?panel=store-timezone`,
    ]) {
      await page.goto(path);
      const sheet = page.getByRole("dialog");
      await expect(sheet).toBeVisible();
      const small = await sheet.evaluate((root) =>
        [...root.querySelectorAll<HTMLElement>("a, button, input, select")]
          .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
          .filter((el) => !(el instanceof HTMLInputElement && el.type === "checkbox"))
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
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const path of [
        `${BASE}/stores?panel=store-new`,
        `${BASE}/stores/${S1}?panel=store-edit`,
        `${BASE}/stores/${S1}?panel=store-timezone`,
      ]) {
        await page.goto(path);
        await expect(page.getByRole("dialog")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `store sheet ${path} ${theme} ${appLocale}`);
      }
    });
  }
});

test("review screenshots: the N3 store sheets", async ({ page, appLocale }) => {
  test.skip(!SHOTS, "NETWORK_SHOTS_DIR not set");
  test.setTimeout(600_000);
  await mockWrites(page);
  for (const theme of ["light", "dark"] as const) {
    await page.goto(BASE);
    await page.evaluate((t) => window.localStorage.setItem("rt.theme.v1:user:u1", t), theme);
    for (const [w, h] of [
      [1280, 800],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      const shot = (name: string) =>
        page.screenshot({ path: `${SHOTS}/network-${name}-${w}-${theme}-${appLocale}.png` });
      await page.goto(`${BASE}/stores?panel=store-new`);
      await expect(page.getByRole("dialog")).toBeVisible();
      await shot("store-new");
      await page.goto(`${BASE}/stores/${S1}?panel=store-edit`);
      await expect(page.getByRole("dialog")).toBeVisible();
      await shot("store-edit");
      await page.goto(`${BASE}/stores/${S1}?panel=store-timezone`);
      await page.getByRole("dialog").locator("select").selectOption("Asia/Riyadh");
      await expect(page.getByRole("dialog").getByRole("checkbox")).toBeVisible();
      await shot("store-timezone");
      await page.goto(`${BASE}/stores/${S2}`);
      await page.locator("#d-net-status").click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await shot("store-suspend");
    }
  }
});
