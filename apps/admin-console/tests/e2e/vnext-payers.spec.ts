import { expectNoAxeViolations } from "./axe";
import { mockRealisticApi, store } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";
import { sideways, smallTargets } from "./vnext-write-checks";

/**
 * RT-1762 (W8): Sales > Payers in the real built shell (owner preview), against a stateful mocked
 * Backend-Core: the list, and "Create payer" (one POST under a key, the new row after the toast).
 * No sideways scroll and 44px targets at 390; axe in light and dark. Role, retry and key evidence
 * is in tests/unit/vnext-payers.test.tsx.
 */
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
type Call = { body: string | null; key: string | null };

function payer(ref: string, over: Record<string, unknown> = {}) {
  return {
    payerRef: ref,
    category: "insurer",
    displayName: "MedCover Insurance",
    externalRef: "INS-99",
    status: "active",
    storeId: null,
    version: 0,
    ...over,
  };
}

async function mockPayers(page: Page): Promise<Call[]> {
  const calls: Call[] = [];
  const rows = [payer("p1")];
  page.on("request", (r) => {
    if (r.url().includes("/settlement/payer-accounts") && r.method() === "POST") {
      calls.push({ body: r.postData(), key: r.headers()["idempotency-key"] ?? null });
    }
  });
  await mockRealisticApi(page, ctx);
  await page.route("**/api/v1/stores", (r) => r.fulfill(json([store])));
  await page.route(/\/api\/v1\/settlement\/payer-accounts(\?.*)?$/, (r) => {
    if (r.request().method() === "POST") {
      const body = JSON.parse(r.request().postData() ?? "{}") as Record<string, unknown>;
      const made = payer(`p${rows.length + 1}`, body);
      rows.unshift(made);
      return r.fulfill(json(made, 201));
    }
    return r.fulfill(json({ items: rows, nextCursor: null }));
  });
  return calls;
}

const LIST = "/next/sales/payers";
const CREATE = `${LIST}?panel=payer-new`;

test.describe("VNext Sales: payers (owner)", () => {
  test("create: one POST under a key, then the new payer in the list", async ({ page }) => {
    const calls = await mockPayers(page);
    await page.goto(LIST);
    await expect(page.getByRole("table")).toBeVisible();
    await page.locator("#d-payer-new").click();
    await expect(page).toHaveURL(/panel=payer-new/);
    const sheet = page.getByRole("dialog");
    await sheet.locator("input[dir=auto]").fill("Acme Corp");
    await page.locator(".d-prod-drawer__f .d-btn--primary").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("table")).toContainText("Acme Corp");
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      category: "credit_customer",
      displayName: "Acme Corp",
      externalRef: null,
      storeId: null,
    });
    expect(calls[0]?.key?.length ?? 0).toBeGreaterThanOrEqual(16);
  });

  test("no sideways scroll, and 44px targets at 390", async ({ page }) => {
    await mockPayers(page);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of [LIST, CREATE]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        expect(await sideways(page), `${path} at ${w}px`).toBeLessThanOrEqual(0);
        if (w === 390) {
          expect(await smallTargets(page), `${path} targets at 390`).toEqual([]);
        }
      }
    }
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing, ${theme}`, async ({ page, appLocale }) => {
      await mockPayers(page);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const path of [LIST, CREATE]) {
        await page.goto(path);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `payers ${path} ${theme} ${appLocale}`);
      }
    });
  }
});
