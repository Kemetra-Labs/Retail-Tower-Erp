import { networkCopyFor } from "../../src/next/network/copy";
import { expectNoAxeViolations } from "./axe";
import { mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1798 (N5a): the pairing-code writes of the Stores & team workspace in the real built shell
 * (owner preview), against a mocked Backend-Core: issue a plain code (the classic body and a fresh
 * Idempotency-Key), the code shown once with its barcode, Back asks before the code is dropped,
 * cancel behind a confirm that names the code and its store; axe on the sheet, the shown code and
 * the confirm in light and dark; the sheet fits at 390. With `NETWORK_SHOTS_DIR` set it writes the
 * N5a frames (RT-1747 section 4). The outcome table, the no-answer stop, Copy and Print are proven in
 * tests/unit/vnext-network-pairing-write.test.tsx.
 */
const SHOTS = process.env.NETWORK_SHOTS_DIR;
const S1 = "0190f000-0000-7000-8000-0000000000a1";
const S2 = "0190f000-0000-7000-8000-0000000000a2";
const id = (n: string) => `0190f000-0000-7000-8000-0000000000${n}`;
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
  { id: S2, code: "MA-02", name: "فرع المعادي", timezone: "Asia/Riyadh", is_active: true },
];
const CODES = [
  {
    pairingCodeId: id("f1"),
    kind: "pair",
    storeId: S2,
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

interface Write {
  url: string;
  body: unknown;
  key: string | undefined;
}

async function mockPairing(page: Page) {
  const writes: Write[] = [];
  await mockRealisticApi(page, ctx);
  await page.route("**/api/v1/stores", (r) => r.fulfill(json(STORES)));
  await page.route(/\/api\/v1\/pairing-codes(\?.*)?$/, (r) => {
    if (r.request().method() !== "POST") {
      return r.fulfill(json({ items: CODES, nextCursor: null }));
    }
    writes.push({
      url: r.request().url(),
      body: r.request().postDataJSON(),
      key: r.request().headers()["idempotency-key"],
    });
    return r.fulfill(
      json(
        {
          pairingCodeId: id("f9"),
          kind: "pair",
          code: CODE,
          storeId: S1,
          terminalLabel: "Till 5",
          createdAt: "2026-12-11T10:00:00Z",
          expiresAt: "2026-12-11T11:00:00Z",
        },
        201,
      ),
    );
  });
  await page.route(/\/api\/v1\/pairing-codes\/[0-9a-f-]{36}\/cancel$/, (r) => {
    writes.push({ url: r.request().url(), body: undefined, key: undefined });
    return r.fulfill(json({ outcome: "cancelled" }));
  });
  return writes;
}

const BASE = "/next/network/pairing";
const GROUPED = "K7QM-4XWP-2RTA";

async function fillIssue(page: Page) {
  const sheet = page.getByRole("dialog");
  await sheet.locator("select").selectOption(S1);
  const inputs = sheet.locator("input");
  await inputs.nth(0).fill("Till 5");
  await inputs.nth(1).fill("Nile Mart Downtown");
  await sheet.locator("textarea").fill("12 Corniche St, Cairo");
  await inputs.nth(2).fill("300-123-456");
}

test.describe("VNext pairing-code writes (owner)", () => {
  test("issue: the classic body with a fresh key; the code is shown once", async ({ page }) => {
    const writes = await mockPairing(page);
    await page.goto(BASE);
    await page.locator("#d-net-issue").click();
    await fillIssue(page);
    await page.getByRole("dialog").locator("button[type=submit]").click();
    await expect(page.getByText(GROUPED)).toBeVisible();
    await expect(page.locator("svg.d-net-barcode path")).toHaveCount(1);
    expect(page.url()).not.toContain(CODE);
    expect(writes).toEqual([
      {
        url: expect.stringMatching(/\/api\/v1\/pairing-codes$/),
        body: {
          storeId: S1,
          terminalLabel: "Till 5",
          branchName: "Nile Mart Downtown",
          branchAddress: "12 Corniche St, Cairo",
          taxRegistrationId: "300-123-456",
        },
        key: expect.stringMatching(/^[\x21-\x7E]{16,128}$/),
      },
    ]);
  });

  test("Back after issue asks first; Close drops the code", async ({ page, appLocale }) => {
    const c = networkCopyFor(appLocale);
    await mockPairing(page);
    await page.goto(BASE);
    await page.locator("#d-net-issue").click();
    await fillIssue(page);
    await page.getByRole("dialog").locator("button[type=submit]").click();
    await expect(page.getByText(GROUPED)).toBeVisible();
    await page.goBack();
    const ask = page.getByRole("alertdialog");
    await expect(ask).toContainText(c.leaveCodeTitle);
    await expect(page.getByText(GROUPED)).toBeVisible();
    await ask.getByRole("button", { name: c.leaveCode }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText(GROUPED)).toHaveCount(0);
  });

  test("cancel asks first, naming the code and its store", async ({ page }) => {
    const writes = await mockPairing(page);
    await page.goto(BASE);
    await page.locator("table button").first().click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText("Gallery till");
    await expect(confirm).toContainText("فرع المعادي");
    await confirm.locator(".d-btn--destructive").click();
    await expect(confirm).toHaveCount(0);
    expect(writes).toEqual([
      expect.objectContaining({ url: expect.stringContaining(`${id("f1")}/cancel`) }),
    ]);
  });

  test("the sheet fits at 390 with 44px targets", async ({ page }) => {
    await mockPairing(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}?panel=pairing-issue`);
    const sheet = page.getByRole("dialog");
    await expect(sheet).toBeVisible();
    for (const step of ["form", "issued"] as const) {
      if (step === "issued") {
        await fillIssue(page);
        await sheet.locator("button[type=submit]").click();
        await expect(page.getByText(GROUPED)).toBeVisible();
      }
      const wide = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(wide, `${step} no sideways scroll`).toBeLessThanOrEqual(390);
      const small = await sheet.evaluate((root) =>
        [...root.querySelectorAll<HTMLElement>("a, button, input, select, textarea")]
          .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
          .map((el) => ({ t: el.textContent?.trim(), h: el.getBoundingClientRect().height }))
          .filter((x) => x.h > 0 && x.h < 44),
      );
      expect(small, `${step} targets at 390`).toEqual([]);
    }
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing on the issue sheet, the code and the confirm, ${theme}`, async ({
      page,
      appLocale,
    }) => {
      await mockPairing(page);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      await page.goto(`${BASE}?panel=pairing-issue`);
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoAxeViolations(page, `pairing issue sheet ${theme} ${appLocale}`);
      await fillIssue(page);
      await page.getByRole("dialog").locator("button[type=submit]").click();
      await expect(page.getByText(GROUPED)).toBeVisible();
      await expectNoAxeViolations(page, `pairing code shown ${theme} ${appLocale}`);
      await page.goto(BASE);
      await page.locator("table button").first().click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await expectNoAxeViolations(page, `pairing cancel confirm ${theme} ${appLocale}`);
    });
  }
});

test("review screenshots: the N5a pairing sheets", async ({ page, appLocale }) => {
  test.skip(!SHOTS, "NETWORK_SHOTS_DIR not set");
  test.setTimeout(600_000);
  await mockPairing(page);
  for (const theme of ["light", "dark"] as const) {
    await page.goto(BASE);
    await page.evaluate((t) => window.localStorage.setItem("rt.theme.v1:user:u1", t), theme);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      const shot = (name: string) =>
        page.screenshot({ path: `${SHOTS}/network-${name}-${w}-${theme}-${appLocale}.png` });
      await page.goto(BASE);
      await expect(page.locator("table")).toBeVisible();
      await shot("pairing-actions");
      await page.goto(`${BASE}?panel=pairing-issue`);
      await expect(page.getByRole("dialog")).toBeVisible();
      await fillIssue(page);
      await shot("pairing-issue");
      await page.getByRole("dialog").locator("button[type=submit]").click();
      await expect(page.getByText(GROUPED)).toBeVisible();
      await shot("pairing-issued");
      await page.goBack();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await shot("pairing-leave");
      await page.goto(BASE);
      await page.locator("table button").first().click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await shot("pairing-cancel");
    }
  }
  // The empty list keeps the same panel and heading as the table (focus after the last cancel).
  await page.route(/\/api\/v1\/pairing-codes(\?.*)?$/, (r) =>
    r.request().method() === "GET"
      ? r.fulfill(json({ items: [], nextCursor: null }))
      : r.fallback(),
  );
  for (const theme of ["light", "dark"] as const) {
    await page.goto(BASE);
    await page.evaluate((t) => window.localStorage.setItem("rt.theme.v1:user:u1", t), theme);
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(BASE);
      await expect(page.locator("#d-net-codes-h")).toBeVisible();
      await expect(page.locator("table")).toHaveCount(0);
      await page.screenshot({
        path: `${SHOTS}/network-pairing-empty-${w}-${theme}-${appLocale}.png`,
      });
    }
  }
});
