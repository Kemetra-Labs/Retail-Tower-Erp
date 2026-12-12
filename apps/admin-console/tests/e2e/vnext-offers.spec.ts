import { expectNoAxeViolations } from "./axe";
import { mockRealisticApi, store } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";
import { sideways, smallTargets } from "./vnext-write-checks";

/**
 * RT-1763 (W9): Sales > Offers in the real built shell (owner preview), against a stateful mocked
 * Backend-Core: the list, an offer's page, Pause in the side sheet (one keyed POST with the reason)
 * and End after a confirm (one keyed POST). No sideways scroll and 44px targets at 390; axe in
 * light and dark. Role, store and retry evidence is in tests/unit/vnext-offers.test.tsx.
 */
const OFFER = "0190f000-0000-7000-8000-00000000a001";
const json = (body: unknown, status = 200) => ({
  status,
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
  active_store: null,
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
type Call = { url: string; body: string | null; key: string | null };

const definition = {
  nameAr: "اشترِ واحصل",
  nameEn: "Buy and get",
  type: "buy_x_get_y_percent",
  parameters: {
    buyQuantity: 1,
    getQuantity: 1,
    percentOff: "40",
    rewardSelection: "cheapest",
    maxApplicationsPerSale: null,
    priceBasis: "resolved_store_price",
  },
  eligibility: { include: { categoryIds: ["0190f000-0000-7000-8000-00000000c001"] } },
  storeScope: { allStores: true },
  schedule: { timeBasis: "store_local", startsAt: "2026-11-20T09:00", endsAt: null },
  offlinePolicy: "allow_cached",
};

async function mockOffers(page: Page): Promise<Call[]> {
  const calls: Call[] = [];
  let current: Record<string, unknown> = {
    offerId: OFFER,
    state: "active",
    draft: null,
    currentVersion: {
      version: 1,
      definition,
      publishedAt: "2026-11-12T10:00:00Z",
      publishedByUserId: "u1",
      eligibleSetCount: 12,
    },
    pause: null,
    pausedStores: [],
    createdAt: "2026-11-12T09:00:00Z",
    updatedAt: "2026-11-12T10:00:00Z",
    endedAt: null,
    archivedAt: null,
    rematerialisationConflicts: [],
  };
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/offers/") && r.method() === "POST") {
      calls.push({ url: r.url(), body: r.postData(), key: r.headers()["idempotency-key"] ?? null });
    }
  });
  await mockRealisticApi(page, ctx);
  await page.route("**/api/v1/stores", (r) => r.fulfill(json([store])));
  await page.route(/\/api\/v1\/offers(\?.*)?$/, (r) =>
    r.fulfill(
      json({
        items: [
          {
            offerId: OFFER,
            state: current.state,
            nameAr: definition.nameAr,
            nameEn: definition.nameEn,
            currentVersion: 1,
            hasDraft: false,
            schedule: definition.schedule,
            storeScope: definition.storeScope,
            updatedAt: "2026-11-12T10:00:00Z",
            rematerialisationConflictCount: 0,
          },
        ],
        nextCursor: null,
      }),
    ),
  );
  await page.route(/\/api\/v1\/offers\/[^/?]+$/, (r) => r.fulfill(json(current)));
  await page.route(/\/api\/v1\/offers\/[^/?]+\/versions(\?.*)?$/, (r) =>
    r.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.route(/\/api\/v1\/offers\/[^/?]+\/(pause|end)$/, (r) => {
    const step = new URL(r.request().url()).pathname.split("/").pop();
    current =
      step === "pause"
        ? {
            ...current,
            state: "paused",
            pause: {
              reason: "Stock check",
              pausedAt: "2026-12-10T10:00:00Z",
              pausedByUserId: "u1",
            },
          }
        : { ...current, state: "ended", endedAt: "2026-12-10T10:00:00Z" };
    return r.fulfill(json(current));
  });
  return calls;
}

const LIST = "/next/sales/offers";
const PAGE = `${LIST}/${OFFER}`;
const PAUSE = `${PAGE}?panel=offer-pause`;

test.describe("VNext Sales: offers (owner)", () => {
  test("pause: a reason, one keyed POST, then the paused state", async ({ page }) => {
    const calls = await mockOffers(page);
    await page.goto(LIST);
    await expect(page.getByRole("table")).toBeVisible();
    await page.getByRole("table").getByRole("link").click();
    await page.locator("#d-offer-pause").click();
    await expect(page).toHaveURL(/panel=offer-pause/);
    await page.getByRole("dialog").locator("textarea").fill("Stock check");
    await page.locator(".d-prod-drawer__f .d-btn--primary").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText("Stock check")).toBeVisible();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toMatch(/\/pause$/);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({ reason: "Stock check" });
    expect(calls[0]?.key?.length ?? 0).toBeGreaterThanOrEqual(16);
  });

  test("end: confirmed first, one keyed POST, then the ended state", async ({ page }) => {
    const calls = await mockOffers(page);
    await page.goto(PAGE);
    await page.locator(".d-sw-actions .d-btn--danger").click();
    const ask = page.getByRole("alertdialog");
    await expect(ask).toBeVisible();
    expect(calls).toHaveLength(0);
    await ask.locator(".d-btn--destructive").click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.locator("#d-offer-pause")).toHaveCount(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toMatch(/\/end$/);
    expect(calls[0]?.key?.length ?? 0).toBeGreaterThanOrEqual(16);
  });

  test("no sideways scroll, and 44px targets at 390", async ({ page }) => {
    await mockOffers(page);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of [LIST, PAGE, PAUSE]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        expect(await sideways(page), `${path} at ${w}px`).toBeLessThanOrEqual(0);
        if (w === 390) {
          expect(await smallTargets(page), `${path} targets at 390`).toEqual([]);
        }
      }
    }
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing, ${theme}`, async ({ page, appLocale }) => {
      await mockOffers(page);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const path of [LIST, PAGE, PAUSE]) {
        await page.goto(path);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `offers ${path} ${theme} ${appLocale}`);
      }
      await page.goto(PAGE);
      await page.locator(".d-sw-actions .d-btn--danger").click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await expectNoAxeViolations(page, `offers end confirm ${theme} ${appLocale}`);
    });
  }
});
