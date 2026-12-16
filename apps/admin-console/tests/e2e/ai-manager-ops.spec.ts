import { join } from "node:path";
import type { MessageKey } from "../../src/i18n/translate";
import { SALE_REF, STORE_A, opsAnswerBody, opsRefusalBody } from "../unit/ai-manager-ops-fixtures";
import { apiError } from "../unit/ai-manager-shift-fixtures";
import { expectNoAxeViolations } from "./axe";
import { type LocaleFixtures, type Page, expect, test } from "./fixtures";
import { type BuiltHarness, HARNESS_BASE, buildHarness } from "./harness/build";

/**
 * RT-1850 against a harness page that mounts the real sync-doctor Ask panel with a MOCKED
 * Backend-Core (Playwright routes, no live API): a sale's posting answer (the diagnosis, a missing
 * state as Unknown, money as received, an untrusted ref fenced), the all-stores rule on the sync
 * page, a repair refusal, a non-disclosing 404, keyboard and live region, and no WCAG 2.1 A/AA axe
 * violation in light, dark and forced colours. Runs once per locale. Set RT1850_SHOTS_DIR to write
 * 2x screenshots.
 */
const PAGE = `${HARNESS_BASE}ai-manager-ops.html`;
const EXPLAIN = "**/api/v1/ai/manager-ops/explain";

test.use({ deviceScaleFactor: 2 });

let harness: BuiltHarness;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  harness = await buildHarness("ai-manager-ops.html");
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
  await page.getByRole("button", { name: t("aiManagerOps.ask"), exact: true }).click();
}

async function shot(page: Page, name: string, appLocale: string): Promise<void> {
  const dir = process.env.RT1850_SHOTS_DIR;
  if (!dir) return;
  await page.screenshot({ path: join(dir, `${name}-${appLocale}.png`), fullPage: true });
}

test("a sale's page: where it stopped, values as read, sources, axe in every mode", async ({
  page,
  t,
  appLocale,
}) => {
  const sent: unknown[] = [];
  await page.route(EXPLAIN, (r) => {
    sent.push(r.request().postDataJSON());
    return r.fulfill(json(opsAnswerBody()));
  });
  await open(page, "?sale=1");
  await ask(page, t, "aiManagerOps.chip.OPS03");
  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  await expect(table.getByRole("columnheader")).toHaveCount(5);
  await expect(table.getByText("-150.2500 EGP")).toBeVisible();
  await expect(table.getByText("SINV-0042")).toBeVisible();
  // A null count and an unknown ERP state: both read Unknown, never zero.
  await expect(table.getByText(t("aiManagerOps.figure.unknown")).first()).toBeVisible();
  await expect(table.getByText("0", { exact: true })).toHaveCount(0);
  await expect(page.getByText(t("aiManagerOps.st.undetermined"))).toBeVisible();
  await expect(page.getByText(t("aiManagerOps.decline.postingNotProven"))).toBeVisible();
  await expect(page.getByText(t("aiManagerOps.diag.boundary.undetermined"))).toBeVisible();
  expect(sent[0]).toEqual({
    templateId: "OPS-03",
    saleRef: SALE_REF,
    storeId: STORE_A,
    period: "current",
    locale: appLocale,
  });
  await shot(page, "ops-answer", appLocale);

  await expectNoAxeViolations(page, `ops answer ${appLocale} light`);
  await page.locator("details.ams-sources summary").click();
  await expectNoAxeViolations(page, `ops answer ${appLocale} sources open`);
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await expectNoAxeViolations(page, `ops answer ${appLocale} dark`);
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await page.emulateMedia({ forcedColors: "active" });
  await expectNoAxeViolations(page, `ops answer ${appLocale} forced colours`);
});

test("the sync page: all stores only with tenant-wide access", async ({ page, t, appLocale }) => {
  const sent: unknown[] = [];
  await page.route(EXPLAIN, (r) => {
    sent.push(r.request().postDataJSON());
    return r.fulfill(json(opsAnswerBody({ templateId: "OPS-01", diagnosis: undefined })));
  });
  await open(page, "?scoped=1");
  await ask(page, t, "aiManagerOps.chip.OPS01");
  await expect(page.getByText(t("aiManagerOps.error.oneStore"))).toBeVisible();
  expect(sent).toHaveLength(0);
  await shot(page, "ops-scope-error", appLocale);
  await expectNoAxeViolations(page, `ops scope error ${appLocale}`);

  await open(page);
  await ask(page, t, "aiManagerOps.chip.OPS01");
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toEqual({
    templateId: "OPS-01",
    storeId: null,
    period: "current",
    locale: appLocale,
  });
});

test("a repair request is refused as persistent text, with no table", async ({
  page,
  t,
  appLocale,
}) => {
  await page.route(EXPLAIN, (r) => r.fulfill(json(opsRefusalBody("write_action_not_supported"))));
  await open(page, "?sale=1");
  await page.getByLabel(t("aiManagerOps.question.label")).fill("retry this sale");
  await page.getByRole("button", { name: t("aiManagerOps.ask"), exact: true }).click();
  await expect(page.getByText(t("aiManagerOps.refusal.write"))).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
  await shot(page, "ops-refusal", appLocale);
  await expectNoAxeViolations(page, `ops refusal ${appLocale}`);
});

test("404 is one non-disclosing message and the panel stays usable", async ({ page, t }) => {
  await page.route(EXPLAIN, (r) => r.fulfill(json(apiError("not_found"), 404)));
  await open(page, "?sale=1");
  await ask(page, t, "aiManagerOps.chip.OPS04");
  const result = page.locator(".ams-result");
  await expect(result.getByText(t("aiManagerOps.denied"))).toBeVisible();
  await expect(result).not.toContainText(/exist|not found|outside|لا يوجد|غير موجود/i);
  await expect(
    page.getByRole("button", { name: t("aiManagerOps.ask"), exact: true }),
  ).toBeEnabled();
});

test("keyboard: chip by Space, Ask by Enter, focus stays, a fresh key per request", async ({
  page,
  t,
}) => {
  const keys: string[] = [];
  await page.route(EXPLAIN, (r) => {
    keys.push(r.request().headers()["idempotency-key"] ?? "");
    return r.fulfill(json(opsAnswerBody()));
  });
  await open(page, "?sale=1");
  const chip = page.getByRole("button", { name: t("aiManagerOps.chip.OPS03"), exact: true });
  await chip.focus();
  await page.keyboard.press("Space");
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  const askButton = page.getByRole("button", { name: t("aiManagerOps.ask"), exact: true });
  await askButton.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("table")).toBeVisible();
  await expect(askButton).toBeFocused();
  await expect(page.locator("output[aria-live='polite']")).toHaveText(
    t("aiManagerOps.announce.answer"),
  );
  await page.keyboard.press("Enter");
  await expect.poll(() => keys.length).toBe(2);
  expect(keys[0]).not.toBe(keys[1]);
});
