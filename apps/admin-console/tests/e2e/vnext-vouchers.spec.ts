import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi, store } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1761 (W7): Sales > Vouchers in the real built shell (owner preview), against a stateful mocked
 * Backend-Core: the list, "Issue vouchers" (one POST under a new key, then the codes once, and
 * closing asks first), a voucher's page and its keyed cancel after a confirm. No sideways scroll
 * and 44px targets at 390; axe in light and dark. Store-limited and refusal evidence is in
 * tests/unit/vnext-vouchers.test.tsx (owner-only preview).
 */
const V1 = "11111111-1111-4111-8111-111111111111";
const V_NEW = "33333333-3333-4333-8333-333333333333";
const BATCH = "22222222-2222-4222-8222-222222222222";
const CODE = "ABCD-EFGH-JKMN-PQRS";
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

function voucher(id: string, over: Record<string, unknown> = {}) {
  return {
    voucher_id: id,
    batch_id: BATCH,
    amount_minor: 5000,
    currency_code: "EGP",
    status: "active",
    expires_at: null,
    applies_to_all_stores: false,
    eligible_store_ids: [STORE],
    note: null,
    created_at: "2026-12-09T08:00:00Z",
    cancelled_at: null,
    redemption: null,
    ...over,
  };
}

async function mockVouchers(page: Page): Promise<Call[]> {
  const calls: Call[] = [];
  const rows = new Map<string, Record<string, unknown>>([[V1, voucher(V1)]]);
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/vouchers") && r.method() === "POST") {
      calls.push({ url: r.url(), body: r.postData(), key: r.headers()["idempotency-key"] ?? null });
    }
  });
  await mockRealisticApi(page, ctx);
  await page.route("**/api/v1/stores", (r) => r.fulfill(json([store])));
  await page.route(/\/api\/v1\/vouchers(\?.*)?$/, (r) => {
    if (r.request().method() === "POST") {
      const made = voucher(V_NEW, { applies_to_all_stores: true, eligible_store_ids: [] });
      rows.set(V_NEW, made);
      return r.fulfill(
        json(
          {
            batch_id: BATCH,
            vouchers: [
              {
                voucher_id: V_NEW,
                code: CODE,
                amount_minor: 5000,
                currency_code: "EGP",
                expires_at: null,
              },
            ],
          },
          201,
        ),
      );
    }
    return r.fulfill(json({ items: [...rows.values()].reverse(), next_cursor: null }));
  });
  await page.route(/\/api\/v1\/vouchers\/[^/?]+$/, (r) => {
    const id = new URL(r.request().url()).pathname.split("/").pop() ?? "";
    const row = rows.get(id);
    return row ? r.fulfill(json(row)) : r.fulfill(json({ error: { code: "not_found" } }, 404));
  });
  await page.route(/\/api\/v1\/vouchers\/[^/?]+\/cancel$/, (r) => {
    const parts = new URL(r.request().url()).pathname.split("/");
    parts.pop();
    const id = parts.pop() ?? "";
    const row = rows.get(id);
    if (!row) return r.fulfill(json({ error: { code: "not_found" } }, 404));
    const done = { ...row, status: "cancelled", cancelled_at: "2026-12-10T10:00:00Z" };
    rows.set(id, done);
    return r.fulfill(json({ voucher: done, already_cancelled: false }));
  });
  return calls;
}

/** Elements under 44px at the current width, in main and in the side sheet and dialogs. */
async function smallTargets(page: Page) {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "main a, main button, main select, main input, [data-ui=vnext] .d-prod-drawer button, [data-ui=vnext] .d-prod-drawer select, [data-ui=vnext] .d-prod-drawer input, [data-ui=vnext] .d-dialog button",
      ),
    ]
      .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
      .map((el) => el.closest<HTMLElement>("label.d-check") ?? el)
      .map((el) => {
        const box = el.getBoundingClientRect();
        return { t: el.textContent?.trim(), h: box.height, w: box.width };
      })
      .filter((x) => x.h > 0 && (x.h < 44 || x.w < 44)),
  );
}

async function sideways(page: Page) {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
}

/** Issue one batch from the sheet, leaving the codes on screen. */
async function showCodes(page: Page) {
  await page.goto(ISSUE);
  await page.getByRole("dialog").locator("input[inputmode=decimal]").fill("50");
  await page.locator(".d-prod-drawer__f .d-btn--primary").click();
  await expect(page.getByRole("dialog")).toContainText(CODE);
}

const LIST = "/next/sales/vouchers";
const ISSUE = `${LIST}?panel=voucher-issue`;
const DETAIL = `${LIST}/${V1}`;

test.describe("VNext Sales: vouchers (owner)", () => {
  test("issue: one POST under a key, the codes once, and closing asks first", async ({ page }) => {
    const calls = await mockVouchers(page);
    await page.goto(LIST);
    await expect(page.getByRole("table")).toBeVisible();
    await page.locator("#d-voucher-issue").click();
    await expect(page).toHaveURL(/panel=voucher-issue/);
    const sheet = page.getByRole("dialog");
    await sheet.locator("input[inputmode=decimal]").fill("50");
    await page.locator(".d-prod-drawer__f .d-btn--primary").click();
    await expect(page.getByRole("dialog")).toContainText(CODE);
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      count: 1,
      amount_minor: 5000,
      expires_at: null,
      applies_to_all_stores: true,
      note: null,
    });
    expect(calls[0]?.key?.length ?? 0).toBeGreaterThanOrEqual(16);
    expect(page.url()).not.toContain(CODE);
    await page.keyboard.press("Escape");
    const ask = page.getByRole("alertdialog");
    await expect(ask).toBeVisible();
    await ask.locator(".d-btn--destructive").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText(CODE)).toHaveCount(0);
    await expect(page.getByRole("table").locator("tbody tr")).toHaveCount(2);
  });

  test("cancel: confirmed first, one keyed POST, then the cancelled state", async ({ page }) => {
    const calls = await mockVouchers(page);
    await page.goto(DETAIL);
    await page.locator("#d-voucher-cancel").click();
    const ask = page.getByRole("alertdialog");
    await expect(ask).toContainText("50.00");
    expect(calls).toHaveLength(0);
    await ask.locator(".d-btn--destructive").click();
    await expect(page.locator("#d-voucher-cancel")).toHaveCount(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toMatch(new RegExp(`/vouchers/${V1}/cancel$`));
    expect(calls[0]?.key?.length ?? 0).toBeGreaterThanOrEqual(16);
  });

  test("no sideways scroll, and 44px targets at 390", async ({ page }) => {
    await mockVouchers(page);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of [LIST, ISSUE, DETAIL]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        expect(await sideways(page), `${path} at ${w}px`).toBeLessThanOrEqual(0);
        if (w === 390) {
          const small = await smallTargets(page);
          expect(small, `${path} targets at 390`).toEqual([]);
        }
      }
    }
  });

  test("the codes sheet and both confirms at 390: no sideways scroll, 44px", async ({ page }) => {
    await mockVouchers(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await showCodes(page);
    expect(await sideways(page), "codes").toBeLessThanOrEqual(0);
    expect(await smallTargets(page), "codes targets").toEqual([]);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toBeVisible();
    expect(await smallTargets(page), "leave confirm targets").toEqual([]);
    await page.goto(DETAIL);
    await page.locator("#d-voucher-cancel").click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    expect(await sideways(page), "cancel confirm").toBeLessThanOrEqual(0);
    expect(await smallTargets(page), "cancel confirm targets").toEqual([]);
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing, ${theme}`, async ({ page, appLocale }) => {
      await mockVouchers(page);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const path of [LIST, ISSUE, DETAIL]) {
        await page.goto(path);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `vouchers ${path} ${theme} ${appLocale}`);
      }
      await showCodes(page);
      await expectNoAxeViolations(page, `vouchers codes ${theme} ${appLocale}`);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await expectNoAxeViolations(page, `vouchers leave confirm ${theme} ${appLocale}`);
      await page.goto(DETAIL);
      await page.locator("#d-voucher-cancel").click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await expectNoAxeViolations(page, `vouchers cancel confirm ${theme} ${appLocale}`);
    });
  }
});
