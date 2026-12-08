import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { context, mockRealisticApi } from "../e2e/compact-shell-data";
import { type Page, expect, test } from "../e2e/fixtures";
import { FIXED_NOW } from "./screen-data";

/**
 * RT-1708 phase 1 (Premium Living shell and navigation): shell evidence captures, run in CI only
 * (the `admin-captures` workflow; no browser on a developer machine). Test code only. In the locale
 * of the Playwright project, mocked Backend-Core, for light and dark and for desktop (1280) and
 * compact (390): the sidebar with its seven areas, the scope menu open, the Ctrl K palette open and
 * the compact drawer open, plus the sidebar as a store manager sees it (no system plumbing). Each
 * state saves a screenshot and the axe results (WCAG 2.1 A/AA) as JSON, and a findings file with
 * what the shell shows. A capture never fails on what a page shows or on an axe finding; it fails
 * only when the shell does not render. The files do not end `__meta.json`, so `build-index.mjs`
 * ignores them.
 */

const OUT = process.env.CAPTURE_DIR ?? "playwright-report/captures";
const TICKET = "RT-1708";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const THEMES = ["light", "dark"] as const;

mkdirSync(OUT, { recursive: true });

const stem = (slug: string, locale: string, theme: string, width: number) =>
  join(OUT, `${TICKET}__shell-${slug}__${locale}__${theme}__${width}`);

const roleContext = (role: string) => ({
  ...context,
  active_role_code: role,
  memberships: context.memberships.map((m) => ({ ...m, role_code: role })),
});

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

/** The user's stored theme is seeded before load: the shell re-applies it on mount. */
async function open(page: Page, theme: (typeof THEMES)[number], width: number): Promise<void> {
  await page.addInitScript(
    ({ userId, value }: { userId: string; value: string }) => {
      localStorage.setItem(`rt.theme.v1:user:${userId}`, value);
      localStorage.setItem("rt.theme.v1:last", value);
    },
    { userId: context.user.id, value: theme },
  );
  await page.clock.setFixedTime(FIXED_NOW);
  await page.setViewportSize({ width, height: width === 1280 ? 1400 : 800 });
  await page.goto("/");
  await page.locator("main").first().waitFor({ state: "visible", timeout: 20_000 });
  // Dark is `data-theme="dark"` on <html>; light is the absence of the attribute (src/theme/theme.ts).
  if (theme === "dark") await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  else await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");
  await settle(page);
}

async function save(page: Page, base: string): Promise<void> {
  await page.screenshot({ path: `${base}.png`, animations: "disabled" });
  const results = await new AxeBuilder({
    page: page as unknown as ConstructorParameters<typeof AxeBuilder>[0]["page"],
  })
    .withTags(AXE_TAGS)
    .analyze();
  const findings = await page.evaluate(() => {
    const text = (e: Element) => e.textContent?.trim() ?? "";
    return {
      path: location.pathname,
      theme: document.documentElement.dataset.theme ?? "light",
      shellClass: document.querySelector(".shell")?.className ?? null,
      navSections: [...document.querySelectorAll(".nav-section")].map(text),
      navEntries: [...document.querySelectorAll(".nav-entry__label")].map(text),
      current: [...document.querySelectorAll("[aria-current='page']")].map(text),
    };
  });
  writeFileSync(
    `${base}__findings.json`,
    `${JSON.stringify(
      {
        ...findings,
        axe: {
          tags: AXE_TAGS,
          violationCount: results.violations.length,
          incompleteCount: results.incomplete.length,
          violations: results.violations,
          incomplete: results.incomplete,
        },
      },
      null,
      2,
    )}\n`,
  );
}

for (const theme of THEMES) {
  test.describe(`${TICKET} shell ${theme}`, () => {
    test("sidebar, scope menu and Ctrl K at 1280", async ({ page, t, appLocale }) => {
      await mockRealisticApi(page);
      await open(page, theme, 1280);
      // The seven areas of DESIGN.md 13.5 in order, then the held-back Management group. The mocked
      // user can add further groups after them (the platform return group), so no total is asserted.
      const headings = page.locator(".sidebar .nav-section");
      const expected = [
        "shell.nav.area.home",
        "shell.nav.area.sales",
        "shell.nav.area.items",
        "shell.nav.area.stock",
        "shell.nav.area.reports",
        "shell.nav.area.accounting",
        "shell.nav.area.settings",
        "shell.nav.section.management",
      ] as const;
      for (const [i, key] of expected.entries()) await expect(headings.nth(i)).toHaveText(t(key));
      await save(page, stem("sidebar", appLocale, theme, 1280));

      await page.locator(".scope__btn").click();
      await page.getByRole("menu").waitFor({ state: "visible" });
      await settle(page);
      await save(page, stem("scope-menu", appLocale, theme, 1280));
      await page.keyboard.press("Escape");

      await page.keyboard.press("Control+K");
      await page.getByRole("dialog").waitFor({ state: "visible" });
      await settle(page);
      await save(page, stem("ctrl-k", appLocale, theme, 1280));
    });

    test("scope row and navigation drawer at 390", async ({ page, t, appLocale }) => {
      await mockRealisticApi(page);
      await open(page, theme, 390);
      await expect(page.locator(".scope__btn")).toBeVisible();
      await save(page, stem("compact", appLocale, theme, 390));

      await page.getByRole("button", { name: t("shell.menu"), exact: true }).click();
      await page.locator(".drawer--start .nav-section").first().waitFor({ timeout: 10_000 });
      await settle(page);
      await save(page, stem("drawer", appLocale, theme, 390));
    });

    test("store manager sidebar at 1280 (no system plumbing, D10)", async ({ page, appLocale }) => {
      await mockRealisticApi(page, roleContext("store_manager"));
      await open(page, theme, 1280);
      await expect(page.locator(".sidebar .nav-section").first()).toBeVisible();
      await save(page, stem("sidebar-store-manager", appLocale, theme, 1280));
    });
  });
}
