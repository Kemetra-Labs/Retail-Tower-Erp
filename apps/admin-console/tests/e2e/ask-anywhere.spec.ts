import { join } from "node:path";
import { copyFor } from "../../src/next/copy";
import { catalogAnswerBody } from "../unit/ai-manager-catalog-fixtures";
import { stockAnswerBody } from "../unit/ai-manager-stock-fixtures";
import { expectNoAxeViolations } from "./axe";
import { LONG_NAME, LONG_TENANT, mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RTV-78: the Ask button and its sheet in the real new Console with a MOCKED Backend-Core, once per
 * locale: nothing without an Ask, the open screen's area first, the same words asked in another area
 * by one press, the next question, a link that leaves the sheet, and no sideways scroll or axe
 * violation on a phone and a desktop. Set RTV78_SHOTS_DIR to write 2x screenshots.
 */
test.use({ deviceScaleFactor: 2 });

const FEATURES = ["sales", "shift", "ops", "stock", "catalog"].map(
  (name) => `ai.manager_${name}.ask_explain`,
);
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const UNREAD = { kind: "refusal", code: "unsupported_question", locale: "en" };

/** What was asked, in order: the area's path part and the request. */
type Sent = Array<{ area: string; body: { question?: string; templateId?: string } }>;

async function mockApp(page: Page, features: readonly string[]): Promise<Sent> {
  const sent: Sent = [];
  await mockRealisticApi(page, {
    user: {
      id: "u1",
      email: "owner@northstar-retail.eg",
      display_name: LONG_NAME,
      is_platform_admin: false,
    },
    active_tenant: { id: "t1", name: LONG_TENANT },
    active_store: null,
    active_role_code: "owner",
    memberships: [
      { tenant_id: "t1", tenant_name: LONG_TENANT, role_code: "owner", store_access_kind: "all" },
    ],
  });
  await page.route("**/api/v1/tenants/t1/ai/entitlements", (r) =>
    r.fulfill(
      json({ features: features.map((featureId) => ({ featureId, availability: "available" })) }),
    ),
  );
  const answers: Record<string, (asked: string | undefined) => unknown> = {
    "manager-stock": (question) => (question ? UNREAD : stockAnswerBody()),
    "manager-catalog": () => catalogAnswerBody(),
  };
  await page.route("**/api/v1/ai/*/explain", (r) => {
    const area = new URL(r.request().url()).pathname.split("/").at(-2) ?? "";
    const body = r.request().postDataJSON() as Sent[number]["body"];
    sent.push({ area, body });
    return r.fulfill(json(answers[area]?.(body.question) ?? UNREAD));
  });
  await page.route("**/api/v1/ai/answer-feedback", (r) => r.fulfill({ status: 204 }));
  return sent;
}

test("without an Ask there is no button", async ({ page, appLocale }) => {
  const c = copyFor(appLocale);
  const read = page.waitForResponse(/\/ai\/entitlements$/);
  await mockApp(page, []);
  await page.goto("/next");
  await read;
  await expect(page.getByRole("heading", { level: 1, name: c.today })).toBeVisible();
  await expect(page.getByRole("button", { name: c.askQuestion })).toHaveCount(0);
});

for (const [name, width] of [
  ["phone", 390],
  ["desktop", 1280],
] as const) {
  test(`${name}: from Stock to another area and on to the next question`, async ({
    page,
    t,
    appLocale,
  }) => {
    const c = copyFor(appLocale);
    await page.setViewportSize({ width, height: 844 });
    const sent = await mockApp(page, FEATURES);
    await page.goto("/next/stock");
    const open = page.getByRole("button", { name: c.askQuestion });
    const box = await open.boundingBox();
    expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(
      name === "phone" ? 44 : 40,
    );
    await open.click();
    const sheet = page.getByRole("dialog", { name: c.askQuestion });
    const area = (id: "stock" | "catalog") =>
      sheet.getByRole("button", { name: t(`briefing.line.${id}`), exact: true });
    await expect(area("stock")).toHaveAttribute("aria-pressed", "true");
    expect(sent).toEqual([]);

    await sheet.getByLabel(t("aiManagerStock.question.label")).fill("باركود مجهول");
    await page.keyboard.press("Enter");
    await sheet
      .getByRole("button", { name: t("askAnywhere.askIn", { area: t("briefing.line.catalog") }) })
      .click();
    await expect(area("catalog")).toHaveAttribute("aria-pressed", "true");
    const next = sheet.getByRole("region", { name: t("askAnywhere.next") });
    await expect(next).toBeVisible();
    expect(sent.map((s) => [s.area, s.body.question])).toEqual([
      ["manager-stock", "باركود مجهول"],
      ["manager-catalog", "باركود مجهول"],
    ]);

    const wide = await page.evaluate(() => {
      const body = document.querySelector('[role="dialog"] .d-insp__b') as Element;
      return [document.documentElement, body].map((el) => el.scrollWidth - el.clientWidth);
    });
    expect(Math.max(...wide)).toBeLessThanOrEqual(0);
    const dir = process.env.RTV78_SHOTS_DIR;
    if (dir) {
      await page.screenshot({ path: join(dir, `ask-${name}-${appLocale}.png`) });
      await next.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(dir, `ask-next-${name}-${appLocale}.png`) });
    }
    await expectNoAxeViolations(page, `ask sheet ${name} ${appLocale} light`);
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
    });
    await expectNoAxeViolations(page, `ask sheet ${name} ${appLocale} dark`);

    // RTV-85: the answer is rated by the keyboard alone, and the rating names no question or figure.
    const rated = page.waitForRequest("**/api/v1/ai/answer-feedback");
    await sheet.getByRole("button", { name: t("askRating.no"), exact: true }).press("Enter");
    if (dir) await page.screenshot({ path: join(dir, `ask-rating-${name}-${appLocale}.png`) });
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    expect((await rated).postDataJSON()).toEqual({
      featureId: "ai.manager_catalog.ask_explain",
      templateId: catalogAnswerBody().templateId,
      verdict: "wrong",
      reason: "figure_wrong",
    });
    await expect(sheet.getByRole("region", { name: t("askRating.thanks") })).toBeFocused();

    await next.getByRole("button").first().click();
    await expect.poll(() => sent.length).toBe(3);
    expect(sent[2]?.body.templateId).toBe("C-03");
    // The new answer is on screen, under the sheet's own header with its close button.
    await expect(sheet.getByRole("table").first()).toBeInViewport();
    await expect(sheet.getByRole("button", { name: c.close, exact: true })).toBeInViewport();

    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(open).toBeFocused();
  });
}

test("a link in an answer leaves the sheet and lands on its screen", async ({
  page,
  t,
  appLocale,
}) => {
  const c = copyFor(appLocale);
  await mockApp(page, FEATURES);
  await page.goto("/next/stock");
  await page.getByRole("button", { name: c.askQuestion }).click();
  const sheet = page.getByRole("dialog", { name: c.askQuestion });
  await sheet.getByRole("button", { name: t("briefing.line.catalog"), exact: true }).click();
  await sheet.getByRole("button", { name: t("aiManagerCatalog.chip.C03"), exact: true }).click();
  await sheet.getByRole("button", { name: t("aiManagerCatalog.ask"), exact: true }).click();
  await sheet.getByRole("link").first().click();
  await expect(sheet).toBeHidden();
  await expect(page).not.toHaveURL(/\/next\/stock$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("[inert]")).toHaveCount(0);

  await page.goBack();
  await expect(page).toHaveURL(/\/next\/stock$/);
  await expect(page.getByRole("button", { name: c.askQuestion })).toBeVisible();
  await expect(sheet).toBeHidden();
});
