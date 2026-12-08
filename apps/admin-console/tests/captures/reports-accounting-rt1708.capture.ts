import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { STORE, context, mockRealisticApi } from "../e2e/compact-shell-data";
import { type Page, expect, test } from "../e2e/fixtures";
import { RUN_A, backlogItem, result, run, suggestionItem } from "../unit/product-recon-fixtures";
import { QUARANTINE_REF, quarantined } from "../unit/sale-quarantine-fixtures";
import { repairItem } from "../unit/sale-sync-fixtures";
import { CAIRO, storeSummary, zeroDays } from "../unit/sales-daily-fixtures";
import { FAILED, FIXED_NOW, json, mockErp, mockSalesDaily } from "./screen-data";

/**
 * RT-1708 phase 4 (Premium Living, Reports and Accounting): evidence captures, run in CI only (the
 * `admin-captures` workflow; no browser on a developer machine). Test code only. In the locale of the
 * Playwright project, mocked Backend-Core with synthetic data, for light and dark and for desktop
 * (1280) and compact (390): the reports index (owner, store manager, and store_staff, who has no
 * Console read access), posting health (owner, a day missing from the read shown as Unknown, a failed
 * read, and the store manager's non-disclosing view), the ERP connection and sync status (owner, a
 * connection with no report and unknown statuses, a failed read, and the store manager's no-access
 * view), the ERPNext mappings, the sales needing repair queue (owner, empty, failed read, denied),
 * the sale quarantine list and item (owner, a state this build does not know, not found, denied) and
 * product reconciliation (the list and a run's results), each as the role the state names (the
 * context answers that exact role, so an owner state is the owner). Each state saves a screenshot,
 * the axe results (WCAG 2.1 A/AA) as JSON, and a findings file with what the page rendered (the scope
 * classes, the headings, the computed style of the plain links, the unknown values, the panels and
 * the info notes, and any table that scrolls inside its panel at that width). A capture never fails
 * on what a page shows or on an axe finding; it fails only when the route crashes. The files do not
 * end `__meta.json`, so `build-index.mjs` ignores them.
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

type Mock = (page: Page) => Promise<void>;
interface State {
  slug: string;
  route: string;
  /** The role the context answers: an owner state is the owner, never the tenant_admin default. */
  role: string;
  mock?: Mock;
}

const fail =
  (glob: string): Mock =>
  async (page) => {
    await page.route(glob, (r) => r.fulfill(FAILED));
  };
const notFound =
  (glob: string): Mock =>
  async (page) => {
    await page.route(glob, (r) =>
      r.fulfill(
        json({ error: { code: "not_found", message: "x", request_id: "req-rt1708" } }, 404),
      ),
    );
  };

/** Runs the given mocks in order: a later route for the same URL wins in Playwright. */
const chain =
  (...steps: Mock[]): Mock =>
  async (page) => {
    for (const step of steps) await step(page);
  };

const NEEDS_REPAIR = "**/api/v1/catalog/sale-sync-ops/needs-repair**";
const QUARANTINED = "**/api/v1/catalog/sale-sync-ops/quarantined-sales**";
const QUARANTINED_ITEM = `**/api/v1/catalog/sale-sync-ops/quarantined-sales/${QUARANTINE_REF}`;
const RECON = "**/api/v1/catalog/erpnext-product-reconciliation";

const sales = (over: Record<string, unknown> = {}) => quarantined({ storeId: STORE, ...over });

const repairQueue: Mock = async (page) => {
  await page.route(NEEDS_REPAIR, (r) =>
    r.fulfill(
      json({
        items: [
          repairItem({ storeId: STORE }),
          repairItem({
            saleRef: "0190f000-0000-7000-8000-0000000007b2",
            externalId: "POS-CAI-0043",
            reasonCode: "unknown_item",
            retryCount: null,
          }),
        ],
        nextCursor: null,
      }),
    ),
  );
};

const quarantineQueue: Mock = async (page) => {
  await page.route(QUARANTINED, (r) => r.fulfill(json({ items: [sales()], nextCursor: null })));
  await page.route(QUARANTINED_ITEM, (r) => r.fulfill(json(sales())));
};

const reconMocks: Mock = async (page) => {
  await page.route(`${RECON}/backlog**`, (r) =>
    r.fulfill(json({ items: [backlogItem(), suggestionItem()], nextCursor: null })),
  );
  await page.route(`${RECON}/runs`, (r) => r.fulfill(json({ items: [run()], nextCursor: null })));
  await page.route(`${RECON}/runs?**`, (r) =>
    r.fulfill(json({ items: [run()], nextCursor: null })),
  );
  await page.route(`${RECON}/runs/${RUN_A}/results**`, (r) =>
    r.fulfill(json({ items: [result()], nextCursor: null })),
  );
};

const mappingMocks: Mock = async (page) => {
  await page.route("**/api/v1/catalog/erpnext-item-mappings**", (r) =>
    r.fulfill(
      json({
        items: [
          {
            id: "0190f000-0000-7000-8000-0000000000b1",
            tenant_product_id: "0190f000-0000-7000-8000-0000000000c1",
            erpnext_item_ref: "ITEM-COLA-330",
            state: "suggested",
            suggestion_source: "manual",
            version: 3,
            suggested_by: null,
            suggested_at: "2026-10-18T09:00:00Z",
            confirmed_by: null,
            confirmed_at: null,
            retired_at: null,
            created_at: "2026-10-18T09:00:00Z",
            updated_at: "2026-10-18T09:00:00Z",
          },
        ],
        nextCursor: null,
      }),
    ),
  );
  await page.route("**/api/v1/catalog/erpnext-warehouse-mappings**", (r) =>
    r.fulfill(json({ items: [] })),
  );
  await page.route("**/api/v1/catalog/erpnext-transit-warehouse-mapping", (r) =>
    r.fulfill(json({ error: { code: "not_found", message: "x", request_id: "r" } }, 404)),
  );
};

const FROM = "2026-10-16";
const TO = "2026-10-23";
const postingUnknownDay: Mock = async (page) => {
  await page.route("**/api/v1/sales-summary?**", (r) =>
    r.fulfill(
      json(
        storeSummary({
          ref: CAIRO,
          timeZone: "Africa/Cairo",
          currentBusinessDate: TO,
          days: zeroDays(FROM, TO).filter((d) => d.businessDate !== "2026-10-19"),
        }),
      ),
    ),
  );
};

/** A connection with no health row and statuses this build does not know: every cell is Unknown. */
const erpUnknown: Mock = async (page) => {
  await mockErp(page);
  await page.route("**/api/v1/connector/health", (r) => r.fulfill(json({ items: [] })));
  await page.route("**/api/v1/catalog/erpnext-sync-ops/summary**", (r) =>
    r.fulfill(
      json({
        domains: [
          { domain: "posting", status: "mystery", headlineCount: null, detail: null },
          {
            domain: "connector_health",
            status: "not_available",
            headlineCount: null,
            detail: null,
          },
        ],
      }),
    ),
  );
  await page.route("**/api/v1/catalog/erpnext-sync-ops/reconciliation-runs**", (r) =>
    r.fulfill(
      json({
        items: [
          {
            runId: "0190f000-0000-7000-8000-0000000000d9",
            storeId: STORE,
            kind: "stock",
            trigger: "scheduled",
            status: "mystery",
            startedAt: "2026-10-12T02:00:00Z",
            finishedAt: null,
            mismatchSummary: {},
          },
          {
            runId: "0190f000-0000-7000-8000-0000000000d8",
            storeId: STORE,
            kind: "stock",
            trigger: "scheduled",
            status: "failed",
            startedAt: "2026-10-11T02:00:00Z",
            finishedAt: "2026-10-11T02:03:00Z",
            mismatchSummary: {},
          },
        ],
        nextCursor: null,
      }),
    ),
  );
};

const STATES: State[] = [
  { slug: "reports-owner", route: "/reports", role: "owner" },
  { slug: "reports-store-manager", route: "/reports", role: "store_manager" },
  { slug: "reports-store-staff-denied", route: "/reports", role: "store_staff" },
  {
    slug: "posting-health-owner",
    route: "/posting-health",
    role: "owner",
    mock: (page) => mockSalesDaily(page),
  },
  {
    slug: "posting-health-unknown-day-owner",
    route: "/posting-health",
    role: "owner",
    mock: postingUnknownDay,
  },
  {
    slug: "posting-health-error",
    route: "/posting-health",
    role: "owner",
    mock: fail("**/api/v1/sales-summary?**"),
  },
  {
    slug: "posting-health-store-manager",
    route: "/posting-health",
    role: "store_manager",
    mock: (page) => mockSalesDaily(page),
  },
  { slug: "erp-connection-owner", route: "/erp-connection", role: "owner", mock: mockErp },
  {
    slug: "erp-connection-unknown-owner",
    route: "/erp-connection",
    role: "owner",
    mock: erpUnknown,
  },
  {
    slug: "erp-connection-error",
    route: "/erp-connection",
    role: "owner",
    mock: chain(mockErp, fail("**/api/v1/connector/instances")),
  },
  {
    slug: "erp-connection-store-manager-denied",
    route: "/erp-connection",
    role: "store_manager",
    mock: mockErp,
  },
  {
    slug: "erp-mappings-owner",
    route: "/erp-connection/mappings",
    role: "owner",
    mock: mappingMocks,
  },
  {
    slug: "erp-mappings-store-manager-denied",
    route: "/erp-connection/mappings",
    role: "store_manager",
    mock: mappingMocks,
  },
  { slug: "needs-repair-owner", route: "/sales-needing-repair", role: "owner", mock: repairQueue },
  {
    slug: "needs-repair-empty",
    route: "/sales-needing-repair",
    role: "owner",
    mock: async (page) => {
      await page.route(NEEDS_REPAIR, (r) => r.fulfill(json({ items: [], nextCursor: null })));
    },
  },
  {
    slug: "needs-repair-error",
    route: "/sales-needing-repair",
    role: "owner",
    mock: fail(NEEDS_REPAIR),
  },
  {
    slug: "needs-repair-store-manager-denied",
    route: "/sales-needing-repair",
    role: "store_manager",
    mock: repairQueue,
  },
  {
    slug: "needs-repair-store-staff-denied",
    route: "/sales-needing-repair",
    role: "store_staff",
    mock: repairQueue,
  },
  { slug: "quarantine-owner", route: "/quarantined-sales", role: "owner", mock: quarantineQueue },
  {
    slug: "quarantine-store-manager-denied",
    route: "/quarantined-sales",
    role: "store_manager",
    mock: quarantineQueue,
  },
  {
    slug: "quarantine-item-owner",
    route: `/quarantined-sales/${QUARANTINE_REF}`,
    role: "owner",
    mock: quarantineQueue,
  },
  {
    slug: "quarantine-item-unknown-state-owner",
    route: `/quarantined-sales/${QUARANTINE_REF}`,
    role: "owner",
    mock: chain(quarantineQueue, async (page) => {
      await page.route(QUARANTINED_ITEM, (r) =>
        r.fulfill(json(sales({ state: "reopened" as never }))),
      );
    }),
  },
  {
    slug: "quarantine-item-not-found",
    route: `/quarantined-sales/${QUARANTINE_REF}`,
    role: "owner",
    mock: chain(quarantineQueue, notFound(QUARANTINED_ITEM)),
  },
  {
    slug: "quarantine-item-store-manager-denied",
    route: `/quarantined-sales/${QUARANTINE_REF}`,
    role: "store_manager",
    mock: quarantineQueue,
  },
  {
    slug: "product-reconciliation-owner",
    route: "/product-reconciliation",
    role: "owner",
    mock: reconMocks,
  },
  {
    slug: "product-reconciliation-store-manager-denied",
    route: "/product-reconciliation",
    role: "store_manager",
    mock: reconMocks,
  },
  {
    slug: "product-reconciliation-run-owner",
    route: `/product-reconciliation/runs/${RUN_A}`,
    role: "owner",
    mock: reconMocks,
  },
];

const stem = (slug: string, locale: string, theme: string, width: number) =>
  join(OUT, `${TICKET}__acct-${slug}__${locale}__${theme}__${width}`);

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
    { userId: "u1", value: theme },
  );
  await page.clock.setFixedTime(FIXED_NOW);
}

async function findings(page: Page, role: string) {
  return page.evaluate((expectedRole: string) => {
    const text = (e: Element) => e.textContent?.trim() ?? "";
    const style = (e: Element) => getComputedStyle(e);
    const marked = ".erp-surface, .sale-sync-surface, .posting-surface, .quarantine-surface";
    return {
      path: location.pathname,
      role: expectedRole,
      theme: document.documentElement.dataset.theme ?? "light",
      scopedSurfaces: document.querySelectorAll(".surface.pl-scope.pl-ops").length,
      scopedViews: document.querySelectorAll(".pl-scope.pl-ops").length,
      headings: [...document.querySelectorAll("main h1")].map(text),
      listBand: document.querySelectorAll(".list-band").length,
      alerts: document.querySelectorAll("main .rtc-alert, main .glance-error").length,
      // The lesson of phases 1 to 3: a link with no class of its own must not be the browser blue.
      plainLinks: [
        ...document.querySelectorAll(`.pl-scope.pl-ops:is(${marked}) a:not([class])`),
      ].map((a) => ({
        text: text(a),
        color: style(a).color,
        minHeight: a.getBoundingClientRect().height,
      })),
      backLinks: [...document.querySelectorAll(".back-links__link")].map((a) => ({
        text: text(a),
        color: style(a).color,
      })),
      unknownCells: [
        ...document.querySelectorAll(
          ".posting-table__unknown, .erp-unknown, .erp-pill--danger:has(> .erp-dot--hollow), .quarantine-surface .badge--danger",
        ),
      ].map((e) => ({
        text: text(e),
        borderStyle: style(e).borderTopStyle,
        color: style(e).color,
      })),
      panels: [...document.querySelectorAll(".erp-panel, .sale-sync__panel, .reports-card")]
        .slice(0, 6)
        .map((e) => ({ cls: e.className, boxShadow: style(e).boxShadow })),
      infoNotes: [...document.querySelectorAll(".erp-linkdown, .sale-sync__intro")].map((e) => ({
        cls: e.className,
        startBorderWidth: style(e).borderInlineStartWidth,
      })),
      // A table that scrolls inside its panel at this width has clipped columns.
      scrollingTables: [...document.querySelectorAll(".data-table__scroll")]
        .filter((e) => e.scrollWidth > e.clientWidth + 1)
        .map((e) => ({
          label: e.getAttribute("aria-labelledby"),
          scrollWidth: e.scrollWidth,
          clientWidth: e.clientWidth,
        })),
      pageOverflowX: document.documentElement.scrollWidth > window.innerWidth,
    };
  }, role);
}

async function save(page: Page, base: string, role: string): Promise<void> {
  await page.screenshot({ path: `${base}.png`, fullPage: true, animations: "disabled" });
  const results = await new AxeBuilder({
    page: page as unknown as ConstructorParameters<typeof AxeBuilder>[0]["page"],
  })
    .withTags(AXE_TAGS)
    .analyze();
  const body = {
    ...(await findings(page, role)),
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
    test.describe(`${TICKET} accounting ${state.slug} (${theme})`, () => {
      test("1280 and 390", async ({ page, appLocale }) => {
        test.setTimeout(90_000);
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await prepare(page, theme);
        // The state's own mocks first, then the role's context last: a later route wins.
        await (state.mock ?? mockRealisticApi)(page);
        await page.route("**/api/v1/context/me", (r) => r.fulfill(json(withRole(state.role))));
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: HEIGHT });
          await page.goto(state.route);
          // A page whose read failed shows its banner or panel error, not necessarily an h1.
          await expect(
            page.locator("main h1, main .rtc-alert, main .glance-error").first(),
          ).toBeVisible({ timeout: 20_000 });
          await settle(page);
          expect(errors, `${state.route} ${theme} ${width}`).toEqual([]);
          await save(page, stem(state.slug, appLocale, theme, width), state.role);
        }
      });
    });
  }
}
