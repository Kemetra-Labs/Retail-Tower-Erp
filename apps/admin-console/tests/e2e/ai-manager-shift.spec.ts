import { join } from "node:path";
import type { MessageKey } from "../../src/i18n/translate";
import {
  STORE_B,
  apiError,
  shiftAnswerBody,
  shiftRefusalBody,
} from "../unit/ai-manager-shift-fixtures";
import { expectNoAxeViolations } from "./axe";
import { type LocaleFixtures, type Page, expect, test } from "./fixtures";
import { type BuiltHarness, HARNESS_BASE, buildHarness } from "./harness/build";

/**
 * RT-1849 against a harness page that mounts the real Shift & Cash Ask panel with a MOCKED
 * Backend-Core (Playwright routes, no live API): an answer on a close's page (amounts as recorded,
 * a missing count as Unknown), the list's store and day controls, a blame refusal, a
 * non-disclosing 404, keyboard and live region, and no WCAG 2.1 A/AA axe violation in light, dark
 * and forced colours. Runs once per locale. Set RT1849_SHOTS_DIR to write 2x screenshots.
 */
const PAGE = `${HARNESS_BASE}ai-manager-shift.html`;
const EXPLAIN = "**/api/v1/ai/manager-shift/explain";

test.use({ deviceScaleFactor: 2 });

let harness: BuiltHarness;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  harness = await buildHarness("ai-manager-shift.html");
});

test.afterAll(async () => {
  await harness?.dispose();
});

const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

async function open(page: Page, query = ""): Promise<void> {
  await harness.serve(page);
  await page.goto(`${PAGE}${query}`);
  await expect(page.getByRole("button", { name: /.+/ }).first()).toBeVisible();
}

async function ask(page: Page, t: LocaleFixtures["t"], chipKey: MessageKey): Promise<void> {
  await page.getByRole("button", { name: t(chipKey), exact: true }).click();
  await page.getByRole("button", { name: t("aiManagerShift.ask"), exact: true }).click();
}

async function shot(page: Page, name: string, appLocale: string): Promise<void> {
  const dir = process.env.RT1849_SHOTS_DIR;
  if (!dir) return;
  await page.screenshot({ path: join(dir, `${name}-${appLocale}.png`), fullPage: true });
}

test("a close's page: the close's figures as recorded, sources, axe in every mode", async ({
  page,
  t,
  appLocale,
}) => {
  const sent: unknown[] = [];
  await page.route(EXPLAIN, (r) => {
    sent.push(r.request().postDataJSON());
    return r.fulfill(json(shiftAnswerBody()));
  });
  await open(page, "?shift=1");
  await ask(page, t, "aiManagerShift.chip.TS1");
  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  await expect(table.getByRole("columnheader")).toHaveCount(5);
  await expect(table.getByText("-12.5000")).toBeVisible();
  await expect(table.getByText(t("aiManagerShift.figure.unknown"))).toBeVisible();
  await expect(table.getByText(t("aiManagerShift.state.direction.shortage"))).toBeVisible();
  await expect(page.getByText(t("aiManagerShift.st.ts1Shortage"))).toBeVisible();
  await expect(page.getByText(t("aiManagerShift.decline.personNotNamed"))).toBeVisible();
  expect(sent[0]).toMatchObject({
    templateId: "T-S1",
    shiftId: "0190f000-0000-7000-8000-00000000c105",
  });
  await shot(page, "shift-answer", appLocale);

  await expectNoAxeViolations(page, `shift answer ${appLocale} light`);
  await page.locator("details.ams-sources summary").click();
  await expectNoAxeViolations(page, `shift answer ${appLocale} sources open`);
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await expectNoAxeViolations(page, `shift answer ${appLocale} dark`);
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await page.emulateMedia({ forcedColors: "active" });
  await expectNoAxeViolations(page, `shift answer ${appLocale} forced colours`);
});

test("the list: a store is required, then the picked store and day are sent", async ({
  page,
  t,
  appLocale,
}) => {
  const sent: unknown[] = [];
  await page.route(EXPLAIN, (r) => {
    sent.push(r.request().postDataJSON());
    return r.fulfill(json(shiftAnswerBody({ templateId: "T-S2" })));
  });
  await open(page);
  await ask(page, t, "aiManagerShift.chip.TS2");
  await expect(page.getByText(t("aiManagerShift.error.noStore"))).toBeVisible();
  expect(sent).toHaveLength(0);
  await shot(page, "shift-list-error", appLocale);
  await expectNoAxeViolations(page, `shift list error ${appLocale}`);

  await page.getByRole("checkbox", { name: "Nasr City" }).check();
  await page.getByRole("radio", { name: t("aiManagerShift.day.yesterday") }).check();
  await page.getByRole("button", { name: t("aiManagerShift.ask"), exact: true }).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toEqual({
    templateId: "T-S2",
    storeIds: [STORE_B],
    dateRef: "yesterday",
    locale: appLocale,
  });
});

test("a blame question is refused as persistent text, with no table", async ({
  page,
  t,
  appLocale,
}) => {
  await page.route(EXPLAIN, (r) =>
    r.fulfill(json(shiftRefusalBody("misconduct_attribution_not_supported"))),
  );
  await open(page, "?shift=1");
  await page.getByLabel(t("aiManagerShift.question.label")).fill("did the cashier steal?");
  await page.getByRole("button", { name: t("aiManagerShift.ask"), exact: true }).click();
  await expect(page.getByText(t("aiManagerShift.refusal.misconduct"))).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
  await shot(page, "shift-refusal", appLocale);
  await expectNoAxeViolations(page, `shift refusal ${appLocale}`);
});

test("404 is one non-disclosing message and the panel stays usable", async ({ page, t }) => {
  await page.route(EXPLAIN, (r) => r.fulfill(json(apiError("not_found"), 404)));
  await open(page, "?shift=1");
  await ask(page, t, "aiManagerShift.chip.TS8");
  const result = page.locator(".ams-result");
  await expect(result.getByText(t("aiManagerShift.denied"))).toBeVisible();
  await expect(result).not.toContainText(/exist|not found|outside|لا يوجد|غير موجود/i);
  await expect(
    page.getByRole("button", { name: t("aiManagerShift.ask"), exact: true }),
  ).toBeEnabled();
});

test("keyboard: chip by Space, Ask by Enter, focus stays, a fresh key per request", async ({
  page,
  t,
}) => {
  const keys: string[] = [];
  await page.route(EXPLAIN, (r) => {
    keys.push(r.request().headers()["idempotency-key"] ?? "");
    return r.fulfill(json(shiftAnswerBody()));
  });
  await open(page, "?shift=1");
  const chip = page.getByRole("button", { name: t("aiManagerShift.chip.TS1"), exact: true });
  await chip.focus();
  await page.keyboard.press("Space");
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  const askButton = page.getByRole("button", { name: t("aiManagerShift.ask"), exact: true });
  await askButton.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("table")).toBeVisible();
  await expect(askButton).toBeFocused();
  await expect(page.locator("output[aria-live='polite']")).toHaveText(
    t("aiManagerShift.announce.answer"),
  );
  await page.keyboard.press("Enter");
  await expect.poll(() => keys.length).toBe(2);
  expect(keys[0]).not.toBe(keys[1]);
});
