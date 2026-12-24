import { join } from "node:path";
import { stockAnswerBody } from "../unit/ai-manager-stock-fixtures";
import { expectNoAxeViolations } from "./axe";
import { expect, test } from "./fixtures";
import { type BuiltHarness, HARNESS_BASE, buildHarness } from "./harness/build";

/**
 * RTV-64 against a harness page that mounts the real stock Ask panel with a MOCKED Backend-Core
 * (Playwright routes, no live API): an answer on a phone-width and a desktop screen with no sideways
 * page scroll, keyboard use, and no WCAG 2.1 A/AA axe violation in light and dark. Runs once per
 * locale. Set RTV64_SHOTS_DIR to write 2x screenshots.
 */
const PAGE = `${HARNESS_BASE}ai-manager-stock.html`;
const EXPLAIN = "**/api/v1/ai/manager-stock/explain";

test.use({ deviceScaleFactor: 2 });

let harness: BuiltHarness;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  harness = await buildHarness("ai-manager-stock.html");
});

test.afterAll(async () => {
  await harness?.dispose();
});

for (const [name, width] of [
  ["phone", 390],
  ["desktop", 1280],
] as const) {
  test(`${name}: keyboard asks, the answer fits, axe clean`, async ({ page, t, appLocale }) => {
    await page.setViewportSize({ width, height: 844 });
    const sent: unknown[] = [];
    await page.route(EXPLAIN, (r) => {
      sent.push(r.request().postDataJSON());
      return r.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(stockAnswerBody()),
      });
    });
    await harness.serve(page);
    await page.goto(PAGE);

    const chip = page.getByRole("button", { name: t("aiManagerStock.chip.ST02"), exact: true });
    await chip.focus();
    await page.keyboard.press("Space");
    await expect(chip).toHaveAttribute("aria-pressed", "true");
    const ask = page.getByRole("button", { name: t("aiManagerStock.ask"), exact: true });
    await ask.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("table")).toHaveCount(2);
    await expect(ask).toBeFocused();
    expect(sent[0]).toEqual({ templateId: "ST-02", storeIds: [], locale: appLocale });
    await expect(page.getByRole("table").getByText("Nasr City")).toHaveCount(2);
    // The unreliable figure is words, never a number.
    await expect(page.getByRole("table").nth(1).getByText(t("stockWhy.notReliable"))).toBeVisible();

    // A wide table scrolls inside its own region; the page never scrolls sideways.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);

    const dir = process.env.RTV64_SHOTS_DIR;
    if (dir) {
      await page.screenshot({
        path: join(dir, `stock-${name}-${appLocale}.png`),
        fullPage: true,
      });
    }
    await expectNoAxeViolations(page, `stock answer ${name} ${appLocale} light`);
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
    });
    await expectNoAxeViolations(page, `stock answer ${name} ${appLocale} dark`);
  });
}
