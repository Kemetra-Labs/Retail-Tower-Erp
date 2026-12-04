import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { context } from "../e2e/compact-shell-data";
import { PRODUCT, mockDetailTemplate } from "../e2e/detail-template-data";
import { type Page, test } from "../e2e/fixtures";
import { FIXED_NOW, json, mockProducts } from "./screen-data";

/**
 * RT-1707 (Premium Living, DESIGN.md §14; validation contract V1 and V6 to V8): the Products states
 * that the `products-list` and `detail-product` screens of v4-evidence do not reach, taken in CI
 * only (owner rule: no browser on the owner's laptop) through the `admin-captures` workflow, with
 * Backend-Core mocked and synthetic data. For each locale project, theme (light, dark) and width
 * (1280, 1024, 390):
 *   inspector-open      the contextual inspector on the list (beside the list at 1280, a dialog
 *                       below, a top-aligned sheet at 390)
 *   inspect-focus       the keyboard focus ring on the row's Inspect control
 *   override-drawer     the store override drawer on the detail page
 *   override-conflict   the same drawer after a 409 stale write (the entered choice kept)
 * It records what it shows; it fails only if the page crashes. Files land flat in CAPTURE_DIR as
 * `RT-1707__<state>__<locale>__<theme>__<width>.png`.
 */
const OUT = process.env.CAPTURE_DIR ?? "playwright-report/captures";
const TICKET = "RT-1707";
const THEMES = ["light", "dark"] as const;
const WIDTHS = [1280, 1024, 390] as const;
const HEIGHT = 800;
mkdirSync(OUT, { recursive: true });

async function prepare(page: Page, theme: (typeof THEMES)[number], width: number): Promise<void> {
  await page.clock.setFixedTime(FIXED_NOW);
  await page.addInitScript(
    ({ choice, userId }: { choice: string; userId: string }) => {
      localStorage.setItem(`rt.theme.v1:user:${userId}`, choice);
      localStorage.setItem("rt.theme.v1:last", choice);
    },
    { choice: theme, userId: context.user.id },
  );
  await page.setViewportSize({ width, height: HEIGHT });
}

async function shot(page: Page, state: string, key: string): Promise<void> {
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.screenshot({ path: join(OUT, `${TICKET}__${state}__${key}.png`), fullPage: true });
}

for (const theme of THEMES) {
  for (const width of WIDTHS) {
    test.describe(`${TICKET} products states (${theme}, ${width})`, () => {
      test("inspector on the list, and the focus ring", async ({ page, appLocale, t }) => {
        const key = `${appLocale}__${theme}__${width}`;
        await prepare(page, theme, width);
        await mockProducts(page);
        await page.goto("/catalog/products");
        await page.getByRole("heading", { level: 1 }).waitFor();
        const first = page.locator(".catalog-card__inspect").first();
        await first.waitFor();
        await first.focus();
        await shot(page, "inspect-focus", key);
        await first.click();
        await page.locator(".catalog-inspector, dialog[open]").first().waitFor();
        await shot(page, "inspector-open", key);
        // The inspector reads the row only: the label of its full-page link is the one control it adds.
        await page.getByRole("link", { name: t("catalog.inspector.fullPage") }).waitFor();
      });

      test("override drawer and a stale write", async ({ page, appLocale, t }) => {
        const key = `${appLocale}__${theme}__${width}`;
        await prepare(page, theme, width);
        await mockDetailTemplate(page);
        await page.route(`**/api/v1/catalog/products/${PRODUCT}/store-overrides/**`, (r) =>
          r.request().method() === "PUT"
            ? r.fulfill(
                json({ error: { code: "stale_write", message: "x", request_id: "req-1707" } }, 409),
              )
            : r.fallback(),
        );
        await page.goto(`/catalog/products/${PRODUCT}`);
        await page.getByRole("heading", { level: 1 }).waitFor();
        const store = context.active_store.name;
        await page.getByRole("button", { name: t("catalog.override.change", { store }) }).click();
        const drawer = page.getByRole("dialog");
        await drawer.waitFor();
        await shot(page, "override-drawer", key);
        await drawer.getByRole("radio").last().check();
        await drawer.getByRole("button", { name: t("catalog.override.save") }).click();
        await drawer
          .locator(".rtc-alert")
          .first()
          .waitFor({ timeout: 10_000 })
          .catch(() => undefined);
        await shot(page, "override-conflict", key);
      });
    });
  }
}
