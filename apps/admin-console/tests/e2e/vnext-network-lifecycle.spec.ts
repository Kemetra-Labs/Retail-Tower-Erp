import { expectNoAxeViolations } from "./axe";
import { mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1799 (N5b): the device lifecycle writes on the VNext Device page in the real built shell (owner
 * preview), against a mocked Backend-Core: revoke with the classic body behind the server's impact
 * preview, the recovery revoke's note and acknowledgement, a blocked verdict with the classic
 * open-shifts link (D4), retire of a revoked device with its replacement codes, and a replacement
 * code shown once. Axe in light and dark; the sheet fits at 390 with 44px targets. With
 * `NETWORK_SHOTS_DIR` set it writes the N5b frames. The outcome table is proven in
 * tests/unit/vnext-network-lifecycle.test.tsx.
 */
const SHOTS = process.env.NETWORK_SHOTS_DIR;
const S1 = "0190f000-0000-7000-8000-0000000000a1";
const S2 = "0190f000-0000-7000-8000-0000000000a2";
const id = (n: string) => `0190f000-0000-7000-8000-0000000000${n}`;
const ACTIVE = id("d1");
const REVOKED = id("d4");
const CODE = "K7QM4XWP2RTA";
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
const detail = (deviceId: string, extra: object = {}) => ({
  deviceId,
  storeId: S1,
  label: "كاشير 1",
  trustState: "active",
  createdAt: "2026-10-01T08:00:00Z",
  expiresAt: "2027-01-01T00:00:00Z",
  lastSeenAt: "2026-12-10T17:40:00Z",
  lastSeenSource: "activity",
  revokedAt: null,
  revokedByUserId: null,
  revokeReason: null,
  retiredAt: null,
  custodyExceptionShiftId: null,
  replacesDeviceId: null,
  replacedByDeviceId: null,
  revokeNote: null,
  retiredByUserId: null,
  retireReason: null,
  ...extra,
});
const DEVICES: Record<string, ReturnType<typeof detail>> = {
  [ACTIVE]: detail(ACTIVE),
  [REVOKED]: detail(REVOKED, {
    label: "Till 4",
    trustState: "revoked",
    revokedAt: "2026-12-02T09:00:00Z",
    revokeReason: "lost",
  }),
};
const SHIFT = {
  shiftId: id("b9"),
  source: "cash_up",
  openedAt: "2026-12-11T07:30:00Z",
  openingCashierUserId: null,
  cashFacts: { view: "server_received", receivedCount: 3, lastReceivedAt: "2026-12-11T09:40:00Z" },
};

/** The server's preview per action and reason: hardware failure is a recovery over an open shift. */
function impactFor(deviceId: string, action: string, reason: string | null) {
  const base = {
    deviceId,
    action,
    revokeReason: reason,
    trustState: DEVICES[deviceId]?.trustState ?? "active",
    verdict: "allowed",
    blockCode: null,
    requires: [] as string[],
    openShift: null as typeof SHIFT | null,
    custodyExceptionShiftId: null,
    cascade: { operatorSessionCount: 2, pendingPairingCodeCount: 1 } as object | null,
    replacesDeviceId: null,
    replacedByDeviceId: null,
    evaluatedAt: "2026-12-11T10:00:00Z",
  };
  if (reason === "hardware_failure") {
    return {
      ...base,
      verdict: "allowed_with_custody_exception",
      requires: ["owner_or_tenant_admin", "note", "acknowledge_custody_exception"],
      openShift: SHIFT,
    };
  }
  if (action === "move") {
    return { ...base, verdict: "blocked", blockCode: "unresolved_cash_session", openShift: SHIFT };
  }
  if (action === "retire") return { ...base, cascade: null };
  return base;
}

interface Write {
  url: string;
  body: unknown;
}

async function mockLifecycle(page: Page) {
  const writes: Write[] = [];
  await mockRealisticApi(page, ctx);
  await page.route("**/api/v1/stores", (r) => r.fulfill(json(STORES)));
  await page.route(/\/api\/v1\/devices\/[0-9a-f-]{36}$/, (r) => {
    const d = DEVICES[r.request().url().split("/").pop() ?? ""];
    return r.fulfill(d ? json(d) : json({ error: { code: "not_found" } }, 404));
  });
  await page.route(/\/api\/v1\/devices\/[0-9a-f-]{36}\/impact\?.*$/, (r) => {
    const url = new URL(r.request().url());
    const deviceId = url.pathname.split("/").at(-2) ?? "";
    return r.fulfill(
      json(
        impactFor(deviceId, url.searchParams.get("action") ?? "", url.searchParams.get("reason")),
      ),
    );
  });
  await page.route(/\/api\/v1\/devices\/[0-9a-f-]{36}\/(revoke|retire)$/, (r) => {
    writes.push({ url: r.request().url(), body: r.request().postDataJSON() });
    const revoke = r.request().url().endsWith("/revoke");
    return r.fulfill(json({ outcome: revoke ? "revoked" : "retired", device: DEVICES[ACTIVE] }));
  });
  await page.route(/\/api\/v1\/pairing-codes(\?.*)?$/, (r) => {
    if (r.request().method() === "POST") {
      writes.push({ url: r.request().url(), body: r.request().postDataJSON() });
      return r.fulfill(
        json(
          {
            pairingCodeId: id("f9"),
            kind: "replace",
            code: CODE,
            storeId: S1,
            terminalLabel: "كاشير 1",
            createdAt: "2026-12-11T10:00:00Z",
            expiresAt: "2026-12-11T11:00:00Z",
          },
          201,
        ),
      );
    }
    return r.fulfill(
      json({
        items: [
          {
            pairingCodeId: id("f3"),
            kind: "replace",
            storeId: S1,
            terminalId: id("f4"),
            terminalLabel: "Till 4 (new)",
            status: "pending",
            replacesDeviceId: REVOKED,
            expiresAt: "2026-12-12T11:00:00Z",
            createdAt: "2026-12-11T11:00:00Z",
          },
        ],
        nextCursor: null,
      }),
    );
  });
  await page.route(/\/api\/v1\/device-health\/[0-9a-f-]{36}$/, (r) =>
    r.fulfill(json({ error: { code: "not_found" } }, 404)),
  );
  return writes;
}

const page_ = (deviceId: string, panel?: string) =>
  `/next/network/devices/${deviceId}${panel ? `?panel=${panel}` : ""}`;
const GROUPED = "K7QM-4XWP-2RTA";
const sheetOf = (page: Page) => page.getByRole("dialog");

async function revokeDetails(page: Page, reason: string) {
  await page.goto(page_(ACTIVE, "device-revoke"));
  await expect(sheetOf(page)).toBeVisible();
  await sheetOf(page)
    .locator("input[type=radio]")
    .nth(reason === "lost" ? 0 : 3)
    .check();
}

async function toReview(page: Page) {
  await sheetOf(page).locator("button[type=submit]").click();
  await expect(sheetOf(page).locator(".d-net-review")).toBeVisible();
}

async function fillBinding(page: Page) {
  const sheet = sheetOf(page);
  const inputs = sheet.locator("input");
  await inputs.nth(0).fill("كاشير 1 الجديد");
  await inputs.nth(1).fill("Nile Mart Downtown");
  await sheet.locator("textarea").fill("12 Corniche St, Cairo");
  await inputs.nth(2).fill("300-123-456");
}

test.describe("VNext device lifecycle (owner)", () => {
  test("revoke: the impact first, then the classic body", async ({ page }) => {
    const writes = await mockLifecycle(page);
    await page.goto(page_(ACTIVE));
    await page.locator("#d-net-act-revoke").click();
    await expect(sheetOf(page)).toBeVisible();
    await sheetOf(page).locator("input[type=radio]").first().check();
    await toReview(page);
    await sheetOf(page).locator("button[type=submit]").click();
    await expect(sheetOf(page).locator("output.em")).toBeVisible();
    expect(writes).toEqual([
      { url: expect.stringMatching(new RegExp(`${ACTIVE}/revoke$`)), body: { reason: "lost" } },
    ]);
  });

  test("revoke opens with no reason chosen, and its action is reachable at 1024x768 (RT-1804)", async ({
    page,
  }) => {
    const writes = await mockLifecycle(page);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(page_(ACTIVE, "device-revoke"));
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible();
    await expect(sheet.locator("input[type=radio]:checked")).toHaveCount(0);
    const submit = sheet.locator("button[type=submit]");
    const box = await submit.boundingBox();
    expect(box).not.toBeNull();
    expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(768);
    // Going on with no reason stays on the details and names the problem; nothing is read or sent.
    await submit.click();
    await expect(sheet.locator(".d-net-review")).toHaveCount(0);
    await expect(sheet.locator("[aria-invalid=true]").first()).toBeVisible();
    expect(writes).toEqual([]);
  });

  test("the recovery revoke sends the note and the acknowledgement", async ({ page }) => {
    const writes = await mockLifecycle(page);
    await revokeDetails(page, "hardware_failure");
    await toReview(page);
    const sheet = sheetOf(page);
    await sheet.locator(".d-net-review textarea").fill("Screen dead; cash in the safe");
    await sheet.locator(".d-net-review input[type=checkbox]").check();
    await sheet.locator("button[type=submit]").click();
    await expect(sheet.locator("output.em")).toBeVisible();
    expect(writes[0]?.body).toEqual({
      reason: "hardware_failure",
      note: "Screen dead; cash in the safe",
      acknowledgeCustodyException: true,
    });
  });

  test("replace: the code is shown once and never in the URL", async ({ page }) => {
    const writes = await mockLifecycle(page);
    await page.goto(page_(ACTIVE, "device-replace"));
    await fillBinding(page);
    await toReview(page);
    await sheetOf(page).locator("button[type=submit]").click();
    await expect(page.getByText(GROUPED)).toBeVisible();
    expect(page.url()).not.toContain(CODE);
    expect(writes[0]?.body).toMatchObject({ storeId: S1, replacesDeviceId: ACTIVE });
  });

  test("the sheet fits at 390 with 44px targets", async ({ page }) => {
    await mockLifecycle(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await revokeDetails(page, "hardware_failure");
    for (const step of ["details", "review"] as const) {
      if (step === "review") await toReview(page);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(wide, `${step} no sideways scroll`).toBeLessThanOrEqual(390);
      const small = await sheetOf(page).evaluate((root) =>
        [
          ...root.querySelectorAll<HTMLElement>(
            "a, button, select, textarea, input:not([type]), .d-check",
          ),
        ]
          .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
          .map((el) => ({ t: el.textContent?.trim(), h: el.getBoundingClientRect().height }))
          .filter((x) => x.h > 0 && x.h < 44),
      );
      expect(small, `${step} targets at 390`).toEqual([]);
    }
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing on the actions, details, review and done, ${theme}`, async ({
      page,
      appLocale,
    }) => {
      await mockLifecycle(page);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      await page.goto(page_(ACTIVE));
      await expect(page.locator("#d-net-act-revoke")).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoAxeViolations(page, `device actions ${theme} ${appLocale}`);
      await revokeDetails(page, "hardware_failure");
      await expectNoAxeViolations(page, `revoke details ${theme} ${appLocale}`);
      await toReview(page);
      await expectNoAxeViolations(page, `revoke review ${theme} ${appLocale}`);
      await page.goto(page_(REVOKED, "device-retire"));
      await sheetOf(page).locator("textarea").fill("End of life");
      await toReview(page);
      await expect(sheetOf(page).locator("input[type=checkbox]")).toBeVisible();
      await expectNoAxeViolations(page, `retire review ${theme} ${appLocale}`);
    });
  }
});

test("review screenshots: the N5b lifecycle sheets", async ({ page, appLocale }) => {
  test.skip(!SHOTS, "NETWORK_SHOTS_DIR not set");
  test.setTimeout(600_000);
  await mockLifecycle(page);
  for (const theme of ["light", "dark"] as const) {
    await page.goto(page_(ACTIVE));
    await page.evaluate((t) => window.localStorage.setItem("rt.theme.v1:user:u1", t), theme);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      const shot = (name: string) =>
        page.screenshot({ path: `${SHOTS}/network-${name}-${w}-${theme}-${appLocale}.png` });
      await page.goto(page_(ACTIVE));
      await expect(page.locator("#d-net-act-revoke")).toBeVisible();
      await shot("device-actions");
      await revokeDetails(page, "hardware_failure");
      await shot("revoke-details");
      await toReview(page);
      await shot("revoke-review-recovery");
      await page.goto(page_(ACTIVE, "device-move"));
      await sheetOf(page).locator("select").selectOption(S2);
      await fillBinding(page);
      await toReview(page);
      await shot("move-blocked");
      await page.goto(page_(REVOKED, "device-retire"));
      await sheetOf(page).locator("textarea").fill("End of life");
      await toReview(page);
      await expect(sheetOf(page).locator("input[type=checkbox]")).toBeVisible();
      await shot("retire-codes");
      await page.goto(page_(ACTIVE, "device-replace"));
      await fillBinding(page);
      await shot("replace-details");
      await toReview(page);
      await sheetOf(page).locator("button[type=submit]").click();
      await expect(page.getByText(GROUPED)).toBeVisible();
      await shot("replace-issued");
    }
  }
});
