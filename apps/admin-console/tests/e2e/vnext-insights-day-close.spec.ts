import { tFor } from "../../src/i18n/react";
import { insightsCopyFor } from "../../src/next/insights/copy";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";
import { sideways, smallTargets } from "./vnext-write-checks";

/**
 * RTV-156 Insights › Day close in the real shell (owner with a store), against a mocked
 * Backend-Core: the five checks of the store's last ended day, one line not done and one not known
 * with their links, a clean day, no write, the keyboard reaches the links, no sideways scroll at
 * 1440 and 390, 44px targets at 390, axe in light. When `DAY_CLOSE_SHOTS_DIR` is set the review
 * screenshots are written there (1440 and 390, light, at 2x).
 */
const SHOTS = process.env.DAY_CLOSE_SHOTS_DIR;
const PATH = "/next/insights/day-close";
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const ctx = {
  user: {
    id: "u1",
    email: "amal@northstar.eg",
    display_name: "Amal Saleh",
    is_platform_admin: false,
  },
  active_tenant: { id: "t1", name: "Northstar Retail" },
  active_store: { id: STORE, name: "Nasr City" },
  active_role_code: "owner",
  memberships: [
    {
      tenant_id: "t1",
      tenant_name: "Northstar Retail",
      role_code: "owner",
      store_access_kind: "all",
    },
  ],
};

async function mockDay(page: Page, { clean }: { clean: boolean }) {
  const calls: { method: string; url: string }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/")) calls.push({ method: r.method(), url: r.url() });
  });
  await mockRealisticApi(page, ctx);
  await page.route(/\/api\/v1\/sales-summary(\?|$)/, (r) =>
    r.fulfill(
      json({
        asOf: "2026-10-23T08:30:00Z",
        stores: [
          {
            storeRef: STORE,
            storeTimezone: "Africa/Cairo",
            currentBusinessDate: "2026-10-23",
            days: [
              {
                businessDate: "2026-10-22",
                kpis: {
                  erpPosting: {
                    posted: 40,
                    pending: clean ? 0 : 2,
                    failed: 0,
                    unknown: 0,
                    beforeBooksStart: 0,
                  },
                  syncStatus: {
                    captured: 0,
                    synced: 42,
                    failedRetryable: 0,
                    failedNeedsRepair: 0,
                  },
                },
              },
            ],
          },
        ],
      }),
    ),
  );
  await page.route(/\/api\/v1\/cash-differences(\?|$)/, (r) =>
    r.fulfill(
      json({
        limits: { currencyCode: "EGP", perShift: "50.0000" },
        stores: [
          {
            storeRef: STORE,
            currencies: [
              {
                currencyCode: "EGP",
                countedCloses: 3,
                closesWithDifference: 0,
                closesAtOrOverLimit: 0,
              },
            ],
            uncountedForcedCloses: 0,
            openShifts: 0,
            silentTills: 0,
          },
        ],
      }),
    ),
  );
  await page.route(/\/api\/v1\/shift-closes(\?|$)/, (r) =>
    r.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.route(/\/api\/v1\/device-health(\?|$)/, (r) =>
    r.fulfill(
      json({
        items: [
          {
            deviceId: "d1",
            storeId: STORE,
            label: "Front till",
            trustState: "active",
            liveness: "online",
            heartbeatAt: "2026-10-23T08:20:00Z",
            saleQueue: {
              pending: 0,
              deadLetter: 0,
              heldPreviousPairing: 0,
              oldestPendingAt: null,
            },
          },
          // Two tills can never be confirmed one by one, so the clean day has one.
          ...(clean
            ? []
            : [
                {
                  deviceId: "d2",
                  storeId: STORE,
                  label: "Back till",
                  trustState: "active",
                  liveness: "delayed",
                  heartbeatAt: "2026-10-22T18:00:00Z",
                  saleQueue: {
                    pending: 0,
                    deadLetter: 0,
                    heldPreviousPairing: 0,
                    oldestPendingAt: null,
                  },
                },
              ]),
        ],
        nextCursor: null,
      }),
    ),
  );
  await page.route(/\/api\/v1\/catalog\/sale-sync-ops\/quarantined-sales(\?|$)/, (r) =>
    r.fulfill(json({ items: [], nextCursor: null })),
  );
  return calls;
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-10-23T09:00:00Z"));
});

test.describe("VNext Insights › Day close: owner", () => {
  test("yesterday: not done and not known lines with links; no write", async ({
    page,
    appLocale,
  }) => {
    const t = tFor(appLocale);
    const calls = await mockDay(page, { clean: false });
    await page.goto(PATH);
    await expect(page.getByText(t("dayClose.verdict.open"))).toBeVisible();
    await expect(
      page.getByRole("link", { name: insightsCopyFor(appLocale).tDayClose }),
    ).toBeVisible();
    await expect(page.getByLabel(t("dayClose.day"))).toHaveValue("2026-10-22");
    const posting = page.locator('[data-check="posting"]');
    await expect(posting).toContainText(t("dayClose.status.open"));
    const tillsRow = page.locator('[data-check="tills"]');
    await expect(tillsRow).toContainText(t("dayClose.status.unknown"));
    await expect(tillsRow).toContainText("Back till");
    const link = posting.getByRole("link", { name: t("dayClose.link.posting") });
    await expect(link).toHaveAttribute(
      "href",
      "/next/insights/posting?from=2026-10-22&to=2026-10-22",
    );
    await link.focus();
    await expect(link).toBeFocused();
    expect(calls.filter((x) => x.method !== "GET" && !x.url.includes("/context/"))).toEqual([]);
  });

  test("a clean day says so", async ({ page, appLocale }) => {
    const t = tFor(appLocale);
    await mockDay(page, { clean: true });
    await page.goto(PATH);
    await expect(page.getByText(t("dayClose.verdict.clean"))).toBeVisible();
    await expect(page.getByText(t("dayClose.status.done"), { exact: true })).toHaveCount(5);
  });

  test("no sideways scroll at 1440 and 390; 44px targets at 390; axe in light", async ({
    page,
    appLocale,
  }) => {
    test.setTimeout(120_000);
    await mockDay(page, { clean: false });
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(PATH);
      await page.waitForLoadState("networkidle");
      expect(await sideways(page), `at ${w}px`).toBeLessThanOrEqual(0);
      if (w === 390) expect(await smallTargets(page), "targets at 390").toEqual([]);
      await expectNoAxeViolations(page, `day close ${w} ${appLocale}`);
    }
  });
});

test.describe("VNext Insights › Day close: review screenshots", () => {
  test.use({ deviceScaleFactor: 2 });
  test("1440 and 390, light", async ({ page, appLocale }) => {
    test.skip(!SHOTS, "DAY_CLOSE_SHOTS_DIR not set");
    test.setTimeout(120_000);
    await mockDay(page, { clean: false });
    await page.addInitScript(() => {
      window.localStorage.setItem("rt.theme.v1:last", "light");
      window.localStorage.setItem("rt.theme.v1:user:u1", "light");
    });
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(PATH);
      await page.waitForLoadState("networkidle");
      await page.screenshot({
        path: `${SHOTS}/day-close-${w}-${appLocale}.png`,
        fullPage: true,
      });
    }
  });
});
