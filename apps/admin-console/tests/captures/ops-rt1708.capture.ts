import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { SALE, SHIFT, context, mockRealisticApi } from "../e2e/compact-shell-data";
import { mockDetailTemplate } from "../e2e/detail-template-data";
import { type Page, expect, test } from "../e2e/fixtures";
import { report } from "../unit/sales-by-store-fixtures";
import { FAILED, FIXED_NOW, json, mockOverview, mockSalesDaily } from "./screen-data";

/**
 * RT-1708 phase 2 (Premium Living, Home and Sales): evidence captures, run in CI only (the
 * `admin-captures` workflow; no browser on a developer machine). Test code only. In the locale of the
 * Playwright project, mocked Backend-Core with synthetic data, for light and dark and for desktop
 * (1280) and compact (390): Home as the owner and as a store manager (D10: no pipeline rail, no
 * posting ring), Home with a failed summary read, the sales search (owner, store manager, failed
 * read, empty page, and store_staff, who has no Console read access), the sale detail (owner, store
 * manager, failed read), daily sales, sales by store, and the shift closes list and detail. Each
 * state saves a screenshot, the axe results (WCAG 2.1 A/AA) as JSON, and a findings file with what
 * the page rendered (the scope classes, the headings, the system rows). A capture never fails on what
 * a page shows or on an axe finding; it fails only when the route crashes. The files do not end
 * `__meta.json`, so `build-index.mjs` ignores them.
 */

const OUT = process.env.CAPTURE_DIR ?? "playwright-report/captures";
const TICKET = "RT-1708";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const THEMES = ["light", "dark"] as const;
const WIDTHS = [1280, 390] as const;
const HEIGHT = 800;

mkdirSync(OUT, { recursive: true });

const withRole = (role: string) => ({
  ...context,
  active_role_code: role,
  memberships: context.memberships.map((m) => ({ ...m, role_code: role })),
});

interface State {
  slug: string;
  route: string;
  mock: (page: Page) => Promise<void>;
}

const asRole = (role: string) => async (page: Page) => {
  await page.route("**/api/v1/context/me", (r) => r.fulfill(json(withRole(role))));
};

const fail = (glob: string) => async (page: Page) => {
  await page.route(glob, (r) => r.fulfill(FAILED));
};

/** Runs the given mocks in order: a later route for the same URL wins in Playwright. */
const chain =
  (...steps: ((page: Page) => Promise<void>)[]) =>
  async (page: Page): Promise<void> => {
    for (const step of steps) await step(page);
  };

/** The base mocks answer as a tenant_admin; the states that are not about another role run as the owner. */
const asOwner = (mock: (page: Page) => Promise<void>) => chain(mock, asRole("owner"));

const STATES: State[] = [
  { slug: "home-owner", route: "/", mock: asOwner(mockOverview) },
  { slug: "home-store-manager", route: "/", mock: chain(mockOverview, asRole("store_manager")) },
  {
    slug: "home-error",
    route: "/",
    mock: chain(asOwner(mockOverview), fail("**/api/v1/sales-summary**")),
  },
  { slug: "sales-owner", route: "/sales", mock: asOwner(mockRealisticApi) },
  {
    slug: "sales-store-manager",
    route: "/sales",
    mock: (page) => mockRealisticApi(page, withRole("store_manager")),
  },
  {
    slug: "sales-store-staff-denied",
    route: "/sales",
    mock: (page) => mockRealisticApi(page, withRole("store_staff")),
  },
  {
    slug: "sales-error",
    route: "/sales",
    mock: chain(asOwner(mockRealisticApi), fail("**/api/v1/sales?**")),
  },
  {
    slug: "sales-empty",
    route: "/sales",
    mock: chain(asOwner(mockRealisticApi), async (page) => {
      await page.route("**/api/v1/sales?**", (r) =>
        r.fulfill(
          json({
            items: [],
            nextCursor: null,
            asOf: "2026-10-08T09:15:00Z",
            storeRef: context.active_store.id,
            storeTimezone: "Africa/Cairo",
          }),
        ),
      );
    }),
  },
  { slug: "sale-detail-owner", route: `/sales/${SALE}`, mock: asOwner(mockDetailTemplate) },
  {
    slug: "sale-detail-store-manager",
    route: `/sales/${SALE}`,
    mock: chain(mockDetailTemplate, asRole("store_manager")),
  },
  {
    slug: "sale-detail-error",
    route: `/sales/${SALE}`,
    mock: chain(asOwner(mockDetailTemplate), fail(`**/api/v1/sales/${SALE}`)),
  },
  { slug: "sales-daily", route: "/sales-daily", mock: asOwner((page) => mockSalesDaily(page)) },
  {
    slug: "sales-by-store",
    route: "/sales-by-store",
    mock: chain(asOwner(mockRealisticApi), async (page) => {
      await page.route("**/api/v1/sales-by-store?**", (r) => r.fulfill(json(report())));
    }),
  },
  { slug: "shift-closes", route: "/shift-closes", mock: asOwner(mockRealisticApi) },
  {
    slug: "shift-close-detail",
    route: `/shift-closes/${SHIFT}`,
    mock: asOwner(mockDetailTemplate),
  },
];

const stem = (slug: string, locale: string, theme: string, width: number) =>
  join(OUT, `${TICKET}__ops-${slug}__${locale}__${theme}__${width}`);

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

async function prepare(page: Page, theme: (typeof THEMES)[number]): Promise<void> {
  await page.addInitScript(
    ({ userId, value }: { userId: string; value: string }) => {
      localStorage.setItem(`rt.theme.v1:user:${userId}`, value);
      localStorage.setItem("rt.theme.v1:last", value);
    },
    { userId: context.user.id, value: theme },
  );
  await page.clock.setFixedTime(FIXED_NOW);
}

async function findings(page: Page) {
  return page.evaluate(() => {
    const text = (e: Element) => e.textContent?.trim() ?? "";
    return {
      path: location.pathname,
      theme: document.documentElement.dataset.theme ?? "light",
      scopedSurfaces: document.querySelectorAll(".surface.pl-scope.pl-ops").length,
      headings: [...document.querySelectorAll("main h1")].map(text),
      systemRows: {
        pipelineRail: document.querySelectorAll(".pipeline-rail").length,
        postingRing: document.querySelectorAll(".posting-ring").length,
      },
      listBand: document.querySelectorAll(".list-band").length,
      alerts: document.querySelectorAll("main .rtc-alert, main .glance-error").length,
    };
  });
}

async function save(page: Page, base: string): Promise<void> {
  await page.screenshot({ path: `${base}.png`, fullPage: true, animations: "disabled" });
  const results = await new AxeBuilder({
    page: page as unknown as ConstructorParameters<typeof AxeBuilder>[0]["page"],
  })
    .withTags(AXE_TAGS)
    .analyze();
  const body = {
    ...(await findings(page)),
    axe: {
      tags: AXE_TAGS,
      violationCount: results.violations.length,
      incompleteCount: results.incomplete.length,
      violations: results.violations,
      incomplete: results.incomplete,
    },
  };
  writeFileSync(`${base}__findings.json`, `${JSON.stringify(body, null, 2)}\n`);
}

for (const theme of THEMES) {
  for (const state of STATES) {
    test.describe(`${TICKET} ops ${state.slug} (${theme})`, () => {
      test("1280 and 390", async ({ page, appLocale }) => {
        test.setTimeout(90_000);
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await prepare(page, theme);
        await state.mock(page);
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: HEIGHT });
          await page.goto(state.route);
          // A page whose read failed shows its banner or panel error, not necessarily an h1.
          await expect(
            page.locator("main h1, main .rtc-alert, main .glance-error").first(),
          ).toBeVisible({ timeout: 20_000 });
          await settle(page);
          expect(errors, `${state.route} ${theme} ${width}`).toEqual([]);
          await save(page, stem(state.slug, appLocale, theme, width));
        }
      });
    });
  }
}
