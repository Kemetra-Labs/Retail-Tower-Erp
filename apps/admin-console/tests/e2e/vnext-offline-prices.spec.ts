import { expectNoAxeViolations } from "./axe";
import { mockRealisticApi, offlineStore, offlineTenant } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";
import { sideways, smallTargets } from "./vnext-write-checks";

/**
 * RTV-20 B6: the offline price screens in the built shell, against a mocked Backend-Core: the
 * organization's value, a store's own value and going back to the organization's, at 1280 and 390
 * in both languages, with axe on the sheet and the confirm. When `OFFLINE_SHOTS_DIR` is set the
 * screens are captured. Answer and role evidence is in tests/unit/vnext-offline-prices.test.tsx.
 */
const SHOTS = process.env.OFFLINE_SHOTS_DIR;
const S1 = "0190f000-0000-7000-8000-0000000000a1";
const R1 = "0190f000-0000-7000-8000-0000000000c1";
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const ctx = {
  user: {
    id: "u1",
    email: "owner@example.test",
    display_name: "Demo Owner",
    is_platform_admin: false,
  },
  active_tenant: { id: "t1", name: "Nile Demo Retail" },
  active_store: null,
  active_role_code: "owner",
  memberships: [
    {
      tenant_id: "t1",
      tenant_name: "Nile Demo Retail",
      role_code: "owner",
      store_access_kind: "all",
    },
  ],
};
const STORE = {
  id: S1,
  tenant_id: "t1",
  code: "ND-1",
  name: "Demo Store 1",
  timezone: "Africa/Cairo",
  is_active: true,
};
const own = {
  ...offlineStore,
  storeId: S1,
  effective: {
    policySource: "store",
    policyRevisionId: R1,
    value: { ...offlineStore.effective.value, offlineMode: "online_only" },
  },
  latestChange: {
    kind: "set",
    reason: "New till",
    createdByUserId: "u1",
    createdAt: "2026-12-20T10:00:00Z",
  },
  latestRevisionId: R1,
};

async function mockOffline(page: Page) {
  const sent: { url: string; body: unknown; key: string | undefined }[] = [];
  let store: unknown = { ...offlineStore, storeId: S1 };
  await mockRealisticApi(page, ctx);
  await page.route("**/api/v1/stores", (r) => r.fulfill(json([STORE])));
  await page.route(/\/api\/v1\/stores\/[^/?]+$/, (r) => r.fulfill(json(STORE)));
  await page.route(/\/api\/v1\/stores\/[^/?]+\/pricing-offline-settings$/, (r) =>
    r.fulfill(json(store)),
  );
  await page.route(/\/pricing-offline-settings\/revisions$/, (r) => {
    const request = r.request();
    const body = request.postDataJSON() as { kind?: string };
    sent.push({ url: request.url(), body, key: request.headers()["idempotency-key"] });
    if (!request.url().includes("/stores/")) return r.fulfill(json(offlineTenant, 201));
    store = body.kind === "set" ? own : { ...offlineStore, storeId: S1 };
    return r.fulfill(json(store, 201));
  });
  return sent;
}

/** The sheet, then the confirm: both fit, have 44px targets and pass axe. Then Save. */
async function reviewAndSave(page: Page, label: string, reason: string) {
  // 44px targets are the phone rule; the desktop density is smaller.
  const phone = (page.viewportSize()?.width ?? 0) < 600;
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  await sheet.locator("form .d-field input").last().fill(reason);
  expect(await sideways(page), label).toBeLessThanOrEqual(0);
  if (phone) expect(await smallTargets(page), label).toEqual([]);
  await expectNoAxeViolations(page, `${label} sheet`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${label}-sheet.png` });
  await sheet.locator("button[type=submit]").click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toBeVisible();
  expect(await sideways(page), label).toBeLessThanOrEqual(0);
  if (phone) expect(await smallTargets(page), label).toEqual([]);
  await expectNoAxeViolations(page, `${label} confirm`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${label}-confirm.png` });
  await confirm.locator("button").last().click();
  await expect(sheet).toHaveCount(0);
}

for (const width of [1280, 390]) {
  test.describe(`VNext offline prices at ${width}`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("the organization's value is changed once, over the revision read", async ({
      page,
      appLocale,
    }) => {
      const sent = await mockOffline(page);
      await page.goto("/next/org/offline-prices");
      const opener = page.locator("#d-offline-edit");
      await expect(opener).toBeEnabled();
      expect(await sideways(page)).toBeLessThanOrEqual(0);
      await expectNoAxeViolations(page, `offline org view ${appLocale} ${width}`);
      if (SHOTS) {
        await page.screenshot({ path: `${SHOTS}/org-${width}-${appLocale}.png`, fullPage: true });
      }
      await opener.click();
      await page.getByRole("dialog").locator("input[inputmode=decimal]").first().fill("48");
      await reviewAndSave(page, `org-${width}-${appLocale}`, "Weekend trading");
      await expect(opener).toBeFocused();
      expect(sent).toHaveLength(1);
      expect(sent[0]?.body).toEqual({
        expectedRevisionId: null,
        value: { ...offlineTenant.tenantLevel.value, maxStalenessSeconds: 172_800 },
        reason: "Weekend trading",
      });
      expect(sent[0]?.key).toBeTruthy();
    });

    test("a store gets its own value, then goes back to the organization's", async ({
      page,
      appLocale,
    }) => {
      const sent = await mockOffline(page);
      await page.goto(`/next/network/stores/${S1}`);
      const set = page.locator("#d-net-offline");
      await expect(set).toBeEnabled();
      await set.click();
      await page.getByRole("dialog").locator("input[type=radio]").last().check();
      await reviewAndSave(page, `store-set-${width}-${appLocale}`, "New till");
      const clear = page.locator("#d-net-offline-clear");
      await expect(clear).toBeVisible();
      expect(await sideways(page)).toBeLessThanOrEqual(0);
      if (SHOTS) {
        await page.screenshot({ path: `${SHOTS}/store-${width}-${appLocale}.png`, fullPage: true });
      }
      await clear.click();
      await reviewAndSave(page, `store-clear-${width}-${appLocale}`, "Back to normal");
      await expect(clear).toHaveCount(0);
      expect(sent.map((s) => s.body)).toEqual([
        {
          expectedRevisionId: null,
          kind: "set",
          value: { ...offlineStore.effective.value, offlineMode: "online_only" },
          reason: "New till",
        },
        { expectedRevisionId: R1, kind: "clear", reason: "Back to normal" },
      ]);
      expect(sent[0]?.key).not.toBe(sent[1]?.key);
    });
  });
}
