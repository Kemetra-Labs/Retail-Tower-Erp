import { networkCopyFor } from "../../src/next/network/copy";
import { expectNoAxeViolations } from "./axe";
import { mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1794 (N2): the Devices, Device page and Pairing codes views of the Stores & team workspace in the
 * real built shell (owner preview), against a mocked Backend-Core with the RT-1747 synthetic fixtures
 * (tenant "Nile Mart": 3 stores, 5 devices, 2 pending codes). The store filter deep link, the device
 * page tabs, a device that is not available; no sideways scroll and 44px targets at 390; axe in
 * light and dark. With `NETWORK_SHOTS_DIR` set it writes the N2 rendered previews (RT-1747 D13, AC2).
 * Other roles are proven in tests/unit/vnext-network-devices.test.tsx: the preview is owner-only.
 */
const SHOTS = process.env.NETWORK_SHOTS_DIR;
const S1 = "0190f000-0000-7000-8000-0000000000a1";
const S2 = "0190f000-0000-7000-8000-0000000000a2";
const S3 = "0190f000-0000-7000-8000-0000000000a3";
const id = (n: string) => `0190f000-0000-7000-8000-0000000000${n}`;
const GONE = id("ee");
const U2 = id("e2");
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
];
const dev = (n: string, label: string | null, storeId: string, extra: object = {}) => ({
  deviceId: id(n),
  storeId,
  label,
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
  ...extra,
});
const DEVICES = [
  dev("d1", "كاشير 1", S2, { custodyExceptionShiftId: id("c1") }),
  dev("d2", "Till 2", S1, { expiresAt: "2026-12-01T00:00:00Z" }),
  dev("d3", null, S3, { lastSeenAt: null, lastSeenSource: null }),
  dev("d4", "Till 4", S1, {
    trustState: "revoked",
    revokedAt: "2026-12-02T09:00:00Z",
    revokedByUserId: U2,
    revokeReason: "lost",
  }),
  dev("d5", "Old Till", S1, { trustState: "retired", retiredAt: "2026-11-20T09:00:00Z" }),
];
const detailOf = (d: (typeof DEVICES)[number]) => ({
  ...d,
  replacesDeviceId: null,
  replacedByDeviceId: d.deviceId === id("d4") ? id("d2") : null,
  revokeNote: d.deviceId === id("d4") ? "Left at the counter overnight." : null,
  retiredByUserId: null,
  retireReason: null,
});
const health = (n: string, storeId: string, queue: object | null) => ({
  deviceId: id(n),
  storeId,
  label: null,
  trustState: "active",
  appVersion: "1.4.0",
  updateChannel: "stable",
  updateState: "idle",
  pendingVersion: null,
  schemaHead: null,
  sourceClockAt: "2026-12-10T17:40:00Z",
  heartbeatAt: queue ? "2026-12-10T17:40:00Z" : null,
  secondsSinceHeartbeat: queue ? 60 : null,
  liveness: "unknown",
  compliance: "unknown",
  minSupportedVersion: null,
  minSupportedGraceUntil: null,
  saleQueue: queue,
});
const HEALTH = [
  health("d1", S2, { pending: 3, deadLetter: 1, heldPreviousPairing: 0, oldestPendingAt: null }),
  health("d2", S1, { pending: 0, deadLetter: 0, heldPreviousPairing: 0, oldestPendingAt: null }),
  health("d3", S3, null),
];
const CODES = [
  {
    pairingCodeId: id("f1"),
    kind: "pair",
    storeId: S3,
    terminalId: id("f2"),
    terminalLabel: "Gallery till",
    status: "pending",
    replacesDeviceId: null,
    expiresAt: "2026-12-12T10:00:00Z",
    createdAt: "2026-12-11T10:00:00Z",
  },
  {
    pairingCodeId: id("f3"),
    kind: "replace",
    storeId: S1,
    terminalId: id("f4"),
    terminalLabel: "Till 2 (new)",
    status: "pending",
    replacesDeviceId: id("d2"),
    expiresAt: "2026-12-12T11:00:00Z",
    createdAt: "2026-12-11T11:00:00Z",
  },
];

async function mockDevices(page: Page) {
  const calls: string[] = [];
  page.on("request", (r) => {
    if (/\/api\/v1\/devices/.test(r.url())) calls.push(r.url());
  });
  await mockRealisticApi(page, ctx);
  await page.route("**/api/v1/stores", (r) => r.fulfill(json(STORES)));
  await page.route(/\/api\/v1\/devices(\?.*)?$/, (r) => {
    const url = new URL(r.request().url());
    const store = url.searchParams.get("store_id");
    const items = store ? DEVICES.filter((d) => d.storeId === store) : DEVICES;
    return r.fulfill(json({ items, nextCursor: null }));
  });
  await page.route(/\/api\/v1\/pairing-codes(\?.*)?$/, (r) =>
    r.fulfill(json({ items: CODES, nextCursor: null })),
  );
  await page.route(/\/api\/v1\/devices\/[0-9a-f-]{36}$/, (r) => {
    const d = DEVICES.find((x) => r.request().url().endsWith(x.deviceId));
    return r.fulfill(
      d ? json(detailOf(d)) : json({ error: { code: "not_found", request_id: "req-404" } }, 404),
    );
  });
  await page.route(/\/api\/v1\/device-health(\?.*)?$/, (r) =>
    r.fulfill(json({ items: HEALTH, nextCursor: null })),
  );
  await page.route(/\/api\/v1\/device-health\/[0-9a-f-]{36}$/, (r) => {
    const h = HEALTH.find((x) => r.request().url().endsWith(x.deviceId));
    return r.fulfill(h ? json(h) : json({ error: { code: "not_found" } }, 404));
  });
  await page.route(/\/api\/v1\/console\/people(\?.*)?$/, (r) =>
    r.fulfill(json({ items: [{ user_id: U2, display_name: "Hany Adel" }] })),
  );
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
const PATHS = [
  ["devices", `${BASE}/devices`],
  ["devices-store", `${BASE}/devices?store=${S1}`],
  ["device-page", `${BASE}/devices/${id("d1")}`],
  ["device-history", `${BASE}/devices/${id("d4")}?tab=history`],
  ["device-missing", `${BASE}/devices/${GONE}`],
  ["pairing", `${BASE}/pairing`],
] as const;

test.describe("VNext Devices and pairing codes (owner)", () => {
  test("Devices: server order, the store filter, the device page and its history", async ({
    page,
    appLocale,
  }) => {
    const c = networkCopyFor(appLocale);
    const calls = await mockDevices(page);
    await page.goto(`${BASE}/devices`);
    await expect(page.locator(`a[href="${BASE}/devices"]`)).toHaveAttribute("aria-current", "page");
    const table = page.locator("table.d-net-table");
    await expect(table.locator("tbody tr")).toHaveCount(5);
    await expect(table.locator("tbody tr").first()).toContainText("كاشير 1");
    await page.locator("select").selectOption(S1);
    await expect(page).toHaveURL(new RegExp(`store=${S1}`));
    await expect(table.locator("tbody tr")).toHaveCount(3);
    expect(calls.some((u) => u.includes(`store_id=${S1}`))).toBe(true);
    await table.getByRole("link", { name: "Till 4" }).click();
    await expect(page).toHaveURL(new RegExp(`${BASE}/devices/${id("d4")}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Till 4" })).toBeVisible();
    await page.locator(`a[href$="?tab=history"]`).click();
    await expect(page.getByText("Hany Adel")).toBeVisible();
    await expect(page.getByText("Left at the counter overnight.")).toBeVisible();
    // Back keeps the list's store filter (classic rule).
    await expect(page.locator(`a[href="${BASE}/devices?store=${S1}"]`).first()).toBeVisible();
    expect(c.tDevices.length).toBeGreaterThan(0);
  });

  test("a device that is not available says so", async ({ page }) => {
    await mockDevices(page);
    await page.goto(`${BASE}/devices/${GONE}`);
    const line = page.locator("section.d-panel.d-net-line");
    await expect(line).toBeVisible();
    // The classic words (devices.detail.notFound), in whichever language the shell opened in.
    await expect(line).toContainText(/This device is not available\.|هذا الجهاز غير متاح\./);
  });

  test("Pairing codes: the live list, never a code value", async ({ page }) => {
    await mockDevices(page);
    await page.goto(`${BASE}/pairing`);
    const table = page.locator("table.d-net-table");
    await expect(table.locator("tbody tr")).toHaveCount(2);
    await expect(table).toContainText("Gallery till");
    await expect(table).toContainText("Riyadh Gallery");
  });

  test("no sideways scroll, and 44px targets at 390", async ({ page }) => {
    await mockDevices(page);
    for (const [w, h] of SIZES) {
      await page.setViewportSize({ width: w, height: h });
      for (const [, path] of PATHS) {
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
                "main a, main button, main input, main select",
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
      await mockDevices(page);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const [, path] of PATHS) {
        await page.goto(path);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `network ${path} ${theme} ${appLocale}`);
      }
    });
  }
});

test("review screenshots: Devices and pairing at 1440, 1280, 1024, 768 and 390", async ({
  page,
  appLocale,
}) => {
  test.skip(!SHOTS, "NETWORK_SHOTS_DIR not set");
  test.setTimeout(600_000);
  await mockDevices(page);
  for (const theme of ["light", "dark"] as const) {
    await page.goto(`${BASE}/devices`);
    await page.evaluate((t) => window.localStorage.setItem("rt.theme.v1:user:u1", t), theme);
    for (const [w, h] of SIZES) {
      await page.setViewportSize({ width: w, height: h });
      for (const [name, path] of PATHS) {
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
