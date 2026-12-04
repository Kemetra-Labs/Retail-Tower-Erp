import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { DEVICE, STORE, context, mockRealisticApi } from "../e2e/compact-shell-data";
import { type Page, expect, test } from "../e2e/fixtures";
import { neverBeat } from "../unit/device-health-fixtures";
import { FAILED, FIXED_NOW, json, mockMembers, mockOverview } from "./screen-data";

/**
 * RT-1708 phase 5 (Premium Living, Settings and the remaining tenant screens): evidence captures, run
 * in CI only (the `admin-captures` workflow; no browser on a developer machine). Test code only. In
 * the locale of the Playwright project, mocked Backend-Core with synthetic data, for light and dark
 * and for desktop (1280) and compact (390): Settings (owner, tenant_admin, store_manager), the device
 * list (owner with a till whose unsent-sales queue the Console cannot read, store_manager, a failed
 * read), a device, the pairing codes, audit (owner, and the store manager's no-access view), stores
 * (list, a store with its hero band, its edit form), users, tenants, offers, vouchers (owner, and the
 * store manager's no-access view), payer accounts, brands, unknown items, alerts, search and account,
 * each as the role the state names (the context answers that exact role, so an owner state is the
 * owner). Each state saves a screenshot, the axe results (WCAG 2.1 A/AA) as JSON, and a findings file
 * with what the page rendered (the scope classes, the headings, the computed style of the plain links,
 * the unknown values, the panels, the store hero and avatars, the touch targets under 44px at 390 and
 * any table that scrolls inside its panel at that width). A capture never fails on what a page shows or
 * on an axe finding; it fails only when the route crashes. The files do not end `__meta.json`, so
 * `build-index.mjs` ignores them.
 */

const OUT = process.env.CAPTURE_DIR ?? "playwright-report/captures";
const TICKET = "RT-1708";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const THEMES = ["light", "dark"] as const;
const WIDTHS = [1280, 390] as const;
const HEIGHT = 800;

mkdirSync(OUT, { recursive: true });

/**
 * The context answers the role the state names. The shared fixture user is a platform admin, and
 * the Console shows a platform admin with an organization open the owner's screens whatever the
 * membership says (effectiveRole.ts, RT-1468), so a store_manager or store_staff state would have
 * rendered the owner view. The user is an ordinary member here, so each state is its role.
 */
const withRole = (role: string) => ({
  ...context,
  user: { ...context.user, is_platform_admin: false },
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

/** Runs the given mocks in order: a later route for the same URL wins in Playwright. */
const chain =
  (...steps: Mock[]): Mock =>
  async (page) => {
    for (const step of steps) await step(page);
  };

const base: Mock = (page) => mockRealisticApi(page);

/** The till's unsent-sales queue is unknown: the device never reported a heartbeat. */
const deviceUnknownQueue: Mock = chain(base, async (page) => {
  await page.route("**/api/v1/device-health?**", (r) =>
    r.fulfill(json({ items: [neverBeat({ deviceId: DEVICE, storeId: STORE })], nextCursor: null })),
  );
});

const offerRows: Mock = chain(base, async (page) => {
  await page.route("**/api/v1/offers?**", (r) =>
    r.fulfill(
      json({
        items: [
          {
            offerId: "0190f000-0000-7000-8000-00000000a001",
            state: "active",
            nameAr: "اشترِ واحصل",
            nameEn: "Buy and get",
            currentVersion: 2,
            hasDraft: false,
            schedule: { timeBasis: "store_local", startsAt: "2026-11-20T09:00", endsAt: null },
            storeScope: { allStores: true },
            updatedAt: "2026-11-12T10:00:00Z",
            rematerialisationConflictCount: 0,
          },
        ],
        nextCursor: null,
      }),
    ),
  );
});

const voucherRows: Mock = chain(base, async (page) => {
  await page.route("**/api/v1/vouchers?**", (r) =>
    r.fulfill(
      json({
        items: [
          {
            voucher_id: "11111111-1111-4111-8111-111111111111",
            batch_id: "22222222-2222-4222-8222-222222222222",
            amount_minor: 5000,
            currency_code: "EGP",
            status: "active",
            expires_at: null,
            applies_to_all_stores: false,
            eligible_store_ids: [STORE],
            note: null,
            created_at: "2026-11-11T10:00:00Z",
            cancelled_at: null,
            redemption: null,
          },
        ],
        next_cursor: null,
      }),
    ),
  );
});

const payerRows: Mock = chain(base, async (page) => {
  await page.route("**/api/v1/settlement/payer-accounts?**", (r) =>
    r.fulfill(
      json({
        items: [
          {
            payerRef: "p1",
            category: "insurer",
            displayName: "MedCover Insurance",
            externalRef: "INS-99",
            status: "active",
            storeId: null,
            version: 0,
          },
          {
            payerRef: "p2",
            category: "patient_plan",
            displayName: "Delta Co",
            externalRef: null,
            status: "suspended",
            storeId: STORE,
            version: 1,
          },
        ],
        nextCursor: null,
      }),
    ),
  );
});

const tenantRows: Mock = chain(base, async (page) => {
  await page.route("**/api/v1/tenants", (r) =>
    r.fulfill(json([{ id: "t1", slug: "northstar", name: "Northstar Retail" }])),
  );
});

const brandRows: Mock = chain(base, async (page) => {
  await page.route("**/api/v1/catalog/brands**", (r) =>
    r.fulfill(
      json({
        items: [
          {
            brandId: "0190f000-0000-7000-8000-00000000d001",
            name: "Nike",
            updatedAt: "2026-11-01T09:00:00Z",
          },
        ],
      }),
    ),
  );
});

const STATES: State[] = [
  { slug: "settings-owner", route: "/settings", role: "owner", mock: base },
  { slug: "settings-tenant-admin", route: "/settings", role: "tenant_admin", mock: base },
  { slug: "settings-store-manager", route: "/settings", role: "store_manager", mock: base },
  { slug: "devices-owner", route: "/devices", role: "owner", mock: base },
  {
    slug: "devices-unknown-queue-owner",
    route: "/devices",
    role: "owner",
    mock: deviceUnknownQueue,
  },
  { slug: "devices-store-manager", route: "/devices", role: "store_manager", mock: base },
  {
    slug: "devices-error",
    route: "/devices",
    role: "owner",
    mock: chain(base, fail("**/api/v1/devices?**")),
  },
  { slug: "device-detail-owner", route: `/devices/${DEVICE}`, role: "owner", mock: base },
  { slug: "pairing-codes-owner", route: "/devices/pairing-codes", role: "owner", mock: base },
  { slug: "audit-owner", route: "/audit", role: "owner", mock: base },
  { slug: "audit-store-manager-denied", route: "/audit", role: "store_manager", mock: base },
  { slug: "stores-owner", route: "/stores", role: "owner", mock: base },
  { slug: "store-detail-owner", route: `/stores/${STORE}`, role: "owner", mock: base },
  { slug: "store-edit-owner", route: `/stores/${STORE}/edit`, role: "owner", mock: base },
  { slug: "users-owner", route: "/operators", role: "owner", mock: mockMembers },
  { slug: "tenants-owner", route: "/tenants", role: "owner", mock: tenantRows },
  { slug: "offers-owner", route: "/offers", role: "owner", mock: offerRows },
  { slug: "offers-store-manager", route: "/offers", role: "store_manager", mock: offerRows },
  { slug: "offers-store-staff-denied", route: "/offers", role: "store_staff", mock: offerRows },
  { slug: "vouchers-owner", route: "/vouchers", role: "owner", mock: voucherRows },
  {
    slug: "vouchers-store-manager-denied",
    route: "/vouchers",
    role: "store_manager",
    mock: voucherRows,
  },
  { slug: "payer-accounts-owner", route: "/payer-accounts", role: "owner", mock: payerRows },
  {
    slug: "payer-accounts-store-manager-denied",
    route: "/payer-accounts",
    role: "store_manager",
    mock: payerRows,
  },
  { slug: "brands-owner", route: "/catalog/brands", role: "owner", mock: brandRows },
  { slug: "unknown-items-owner", route: "/unknown-items", role: "owner", mock: base },
  { slug: "alerts-owner", route: "/alerts", role: "owner", mock: mockOverview },
  { slug: "search-owner", route: "/search", role: "owner", mock: base },
  { slug: "account-owner", route: "/account", role: "owner", mock: base },
];

const stem = (slug: string, locale: string, theme: string, width: number) =>
  join(OUT, `${TICKET}__settings-${slug}__${locale}__${theme}__${width}`);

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
    const visible = (e: Element) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && style(e).visibility !== "hidden";
    };
    const pair = ".pl-scope.pl-ops.pl-page";
    return {
      path: location.pathname,
      role: expectedRole,
      theme: document.documentElement.dataset.theme ?? "light",
      pairs: document.querySelectorAll(pair).length,
      pairHoldsMain: document.querySelector(`main ${pair}, ${pair} h1`) !== null,
      headings: [...document.querySelectorAll("main h1")].map(text),
      listBand: document.querySelectorAll(".list-band").length,
      alerts: document.querySelectorAll("main .rtc-alert, main .glance-error").length,
      // The lesson of phases 1 to 4: a link with no class of its own must not be the browser blue.
      plainLinks: [...document.querySelectorAll(`${pair} a:not([class])`)].map((a) => ({
        text: text(a),
        color: style(a).color,
        height: a.getBoundingClientRect().height,
      })),
      unknownValues: [
        ...document.querySelectorAll(
          `${pair} :is(.unknown-value, .device-flag--unknown, .device-trust--unknown)`,
        ),
      ].map((e) => ({
        text: text(e),
        borderStyle: style(e).borderTopStyle,
        color: style(e).color,
      })),
      panels: [
        ...document.querySelectorAll(
          ".section-panel, .members-panel, .audit-results, .unknown-results, .device-insight",
        ),
      ]
        .slice(0, 8)
        .map((e) => ({ cls: e.className, boxShadow: style(e).boxShadow })),
      storeHero: [...document.querySelectorAll(".store-hero")].map((e) => ({
        background: style(e).backgroundColor,
        backgroundImage: style(e).backgroundImage,
        color: style(e).color,
        title: (e.querySelector(".page-header__title") as HTMLElement | null)?.innerText ?? "",
        titleColor: e.querySelector(".page-header__title")
          ? style(e.querySelector(".page-header__title") as Element).color
          : null,
      })),
      initials: [...document.querySelectorAll(".store-initials, .member-table .avatar")]
        .slice(0, 4)
        .map((e) => ({ background: style(e).backgroundColor, color: style(e).color })),
      bandNotes: [...document.querySelectorAll(".audit-band-note")].map((e) => ({
        color: style(e).color,
        background: style(e).backgroundColor,
      })),
      // V10: interactive targets under 44px on a compact page.
      smallTargets:
        window.innerWidth <= 768
          ? [
              ...document.querySelectorAll(
                `${pair} :is(a, button, select, input:not([type=hidden]))`,
              ),
            ]
              .filter(visible)
              .filter((e) => e.getBoundingClientRect().height < 43.5)
              .slice(0, 25)
              .map((e) => ({
                tag: e.tagName.toLowerCase(),
                text: text(e).slice(0, 40),
                cls: String(e.className).slice(0, 60),
                height: Math.round(e.getBoundingClientRect().height),
              }))
          : [],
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
    test.describe(`${TICKET} settings ${state.slug} (${theme})`, () => {
      test("1280 and 390", async ({ page, appLocale, t }) => {
        test.setTimeout(90_000);
        const errors: string[] = [];
        const consoleErrors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        page.on("console", (m) => {
          if (m.type() === "error") consoleErrors.push(m.text().slice(0, 300));
        });
        await prepare(page, theme);
        // The state's own mocks first, then the role's context last: a later route wins.
        await (state.mock ?? base)(page);
        await page.route("**/api/v1/context/me", (r) => r.fulfill(json(withRole(state.role))));
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: HEIGHT });
          await page.goto(state.route);
          // The requested screen's own marker: the layout route's pair holds the page, so only a
          // screen that rendered fills it. A page whose read failed shows its banner or panel error,
          // not necessarily an h1, but always inside the pair. The shell's route error fallback
          // renders outside it (and carries a role=alert of its own), so it can never satisfy this.
          const ready = page
            .locator("main .pl-scope.pl-ops.pl-page")
            .locator("h1, .rtc-alert, .glance-error")
            .first();
          try {
            await expect(ready).toBeVisible({ timeout: 20_000 });
          } catch (cause) {
            // A state that never rendered its screen fails, and says what the page showed instead.
            const shown = await page
              .evaluate(() => ({
                path: location.pathname,
                headings: [...document.querySelectorAll("main h1")].map((h) => h.textContent),
                pairs: document.querySelectorAll(".pl-scope.pl-ops.pl-page").length,
                main: document.querySelector("main")?.innerHTML.replace(/\s+/g, " ").slice(0, 600),
              }))
              .catch(() => null);
            throw new Error(
              `${state.route} ${theme} ${width}: the screen did not render. Showed: ${JSON.stringify(shown)}. Console: ${JSON.stringify(consoleErrors.slice(0, 5))}`,
              { cause },
            );
          }
          // A crashed route is a failed state, never a screenshot of the fallback.
          await expect(
            page.locator("main h1").filter({ hasText: t("app.routeError.title") }),
            `${state.route} ${theme} ${width}: the route error fallback rendered`,
          ).toHaveCount(0);
          await settle(page);
          expect(errors, `${state.route} ${theme} ${width}`).toEqual([]);
          await save(page, stem(state.slug, appLocale, theme, width), state.role);
        }
      });
    });
  }
}
