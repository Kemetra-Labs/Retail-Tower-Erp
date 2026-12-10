import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi, store } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1755 (W3a): Stock > Transfers in the real built shell (owner preview), against a stateful
 * mocked Backend-Core: the tenant's Transfers, one Transfer's page, and "New transfer" (source,
 * destination, a product from the picker with the source's on-hand, a keyed POST, then the new
 * Transfer's page in place of the sheet). No sideways scroll and 44px targets at 390; axe in light
 * and dark. When `TRANSFERS_SHOTS_DIR` is set it writes the review screenshots too. Store-manager
 * evidence (any active destination) is in tests/unit/vnext-transfers.test.tsx (owner-only preview).
 */
const SHOTS = process.env.TRANSFERS_SHOTS_DIR;
const INV = "/api/inventory/v1";
const OTHER = "0190f000-0000-7000-8000-0000000005a2";
const T1 = "0190f000-0000-7000-8000-00000000c001";
const T_NEW = "0190f000-0000-7000-8000-00000000c0ff";
const P1 = "0190f000-0000-7000-8000-0000000009b1";
const ME = "u1";
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const ctx = {
  user: {
    id: ME,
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

function transfer(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    sourceStoreId: STORE,
    destinationStoreId: OTHER,
    state: "in_transit",
    lines: [
      {
        id: `${id.slice(0, -4)}b001`,
        lineSeq: 1,
        tenantProductRef: P1,
        stockingUnit: "kg",
        trackingIdentityId: null,
        quantity: "10.0000",
        dispatchedQuantity: "10.0000",
        receivedQuantity: "4.0000",
        shortClosedQuantity: "0.0000",
        inTransitQuantity: "6.0000",
        dispatchMovementId: null,
      },
    ],
    reason: "Weekend restock",
    createdBy: ME,
    createdAt: "2026-12-09T08:00:00Z",
    approval: { by: ME, at: "2026-12-09T09:00:00Z" },
    reservation: null,
    dispatch: { by: ME, at: "2026-12-09T10:00:00Z" },
    dispatchIntegrationState: null,
    shortClose: null,
    closure: null,
    cancellation: null,
    receiptCount: 1,
    updatedAt: "2026-12-09T10:00:00Z",
    ...over,
  };
}

async function mockTransfers(page: Page): Promise<Call[]> {
  const calls: Call[] = [];
  const rows = new Map([[T1, transfer(T1)]]);
  page.on("request", (r) => {
    if (r.url().includes("/shipment-transfers") && r.method() === "POST") {
      calls.push({
        url: r.url(),
        body: r.postData(),
        key: r.headers()["idempotency-key"] ?? null,
      });
    }
  });
  await mockRealisticApi(page, ctx);
  const stores = [store, { ...store, id: OTHER, code: "ALX-2000", name: "Alexandria Corniche" }];
  await page.route("**/api/v1/stores", (r) => r.fulfill(json(stores)));
  await page.route(`**${INV}/**`, (r) =>
    r.fulfill(json({ error: { code: "not_found", message: "Not found." } }, 404)),
  );
  await page.route("**/api/v1/catalog/products?**", (r) =>
    r.fulfill(
      json({
        items: [{ productId: P1, name: "Olive oil 1L", primarySku: "OIL-1", trackingMode: "none" }],
        nextCursor: null,
      }),
    ),
  );
  await page.route(/\/api\/v1\/catalog\/products\/[^/?]+$/, (r) => {
    const id = r.request().url().split("/").pop();
    return r.fulfill(json({ summary: { productId: id, name: "Olive oil 1L" } }));
  });
  await page.route(`**${INV}/on-hand/**`, (r) => {
    const [storeId, productId] = new URL(r.request().url()).pathname.split("/").slice(-2);
    return r.fulfill(
      json({
        storeId,
        productId,
        quantity: "40.0000",
        stockingUnit: "kg",
        negativeBalance: false,
        sellableQuantity: "36.0000",
        statusQuantities: [],
      }),
    );
  });
  await page.route(new RegExp(`${INV}/shipment-transfers(\\?.*)?$`), (r) => {
    if (r.request().method() === "POST") {
      const body = JSON.parse(r.request().postData() ?? "{}");
      const made = transfer(T_NEW, {
        state: "draft",
        destinationStoreId: body.destinationStoreId,
        approval: null,
        dispatch: null,
        receiptCount: 0,
      });
      rows.set(T_NEW, made);
      return r.fulfill(json(made, 201));
    }
    return r.fulfill(json({ items: [...rows.values()].reverse(), nextCursor: null }));
  });
  await page.route(new RegExp(`${INV}/shipment-transfers/[^/?]+$`), (r) => {
    const id = new URL(r.request().url()).pathname.split("/").pop() ?? "";
    const row = rows.get(id);
    return row ? r.fulfill(json(row)) : r.fulfill(json({ error: { code: "not_found" } }, 404));
  });
  return calls;
}

const LIST = "/next/stock/transfers";
const NEW = `${LIST}?panel=transfer-new`;
const DETAIL = `${LIST}/${T1}`;

test.describe("VNext Stock: transfers (owner)", () => {
  test("New transfer: one keyed POST, then the new Transfer in place of the sheet", async ({
    page,
  }) => {
    const calls = await mockTransfers(page);
    await page.goto(LIST);
    await expect(page.getByRole("table")).toBeVisible();
    await page.locator("#d-transfer-new").click();
    await expect(page).toHaveURL(/panel=transfer-new/);
    const sheet = page.getByRole("dialog");
    const selects = sheet.locator(".d-prod-editfields select");
    await expect(selects.nth(0).locator(`option[value="${STORE}"]`)).toBeAttached();
    await selects.nth(0).selectOption(STORE);
    await expect(selects.nth(1).locator(`option[value="${OTHER}"]`)).toBeAttached();
    await selects.nth(1).selectOption(OTHER);
    await sheet.locator("input[type=search]").fill("oil");
    await sheet.locator(".d-count-searchrow .d-btn").click();
    await sheet.locator(".d-transfer-results .d-btn").first().click();
    const line = sheet.getByTestId("transfer-create-line");
    await expect(line.locator(".d-transfer-figures")).toBeVisible();
    await line.locator("input[inputmode=decimal]").fill("2.5");
    await page.locator(".d-prod-drawer__f .d-btn--primary").click();
    await expect(page).toHaveURL(new RegExp(`${LIST}/${T_NEW}$`));
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      sourceStoreId: STORE,
      destinationStoreId: OTHER,
      lines: [
        { tenantProductRef: P1, quantity: "2.5", stockingUnit: "kg", trackingIdentityId: null },
      ],
      reason: null,
    });
    expect(calls[0]?.key?.length ?? 0).toBeGreaterThanOrEqual(16);
    await expect(page.getByTestId("transfer-line")).toHaveCount(1);
    // The sheet's entry became the Transfer: Back returns to the list, not the sheet.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${LIST}$`));
  });

  test("a Transfer's page shows its lines as the server sent them", async ({ page }) => {
    await mockTransfers(page);
    await page.goto(DETAIL);
    const line = page.getByTestId("transfer-line");
    await expect(line).toHaveCount(1);
    await expect(line).toContainText("6.0000");
    await expect(page.locator("a[href='/inventory/transfers']")).toBeVisible();
  });

  test("no sideways scroll, and 44px targets at 390", async ({ page }) => {
    await mockTransfers(page);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of [LIST, NEW, DETAIL]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(over, `${path} at ${w}px`).toBeLessThanOrEqual(0);
        if (w === 390) {
          const small = await page.evaluate(() =>
            [
              ...document.querySelectorAll<HTMLElement>(
                "main a, main button, main select, main input, [data-ui=vnext] .d-prod-drawer button, [data-ui=vnext] .d-prod-drawer select, [data-ui=vnext] .d-prod-drawer input",
              ),
            ]
              .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
              .map((el) => el.closest<HTMLElement>("label.d-check") ?? el)
              .map((el) => ({ t: el.textContent?.trim(), h: el.getBoundingClientRect().height }))
              .filter((x) => x.h > 0 && x.h < 44),
          );
          expect(small, `${path} targets at 390`).toEqual([]);
        }
      }
    }
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing, ${theme}`, async ({ page, appLocale }) => {
      await mockTransfers(page);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const path of [LIST, NEW, DETAIL]) {
        await page.goto(path);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `transfers ${path} ${theme} ${appLocale}`);
      }
    });
  }
});

test("review screenshots: transfers at 1440, 1024 and 390", async ({ page, appLocale }) => {
  test.skip(!SHOTS, "TRANSFERS_SHOTS_DIR not set");
  test.setTimeout(300_000);
  await mockTransfers(page);
  for (const theme of ["light", "dark"] as const) {
    await page.goto(LIST);
    await page.evaluate((t) => window.localStorage.setItem("rt.theme.v1:user:u1", t), theme);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const [name, path] of [
        ["list", LIST],
        ["new", NEW],
        ["detail", DETAIL],
      ] as const) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        await page.screenshot({
          path: `${SHOTS}/transfers-${name}-${w}-${theme}-${appLocale}.png`,
          fullPage: true,
        });
      }
    }
  }
});
