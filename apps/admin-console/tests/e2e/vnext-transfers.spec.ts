import { tFor } from "../../src/i18n/react";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi, store } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";
import { sideways, smallTargets } from "./vnext-write-checks";

/**
 * RT-1755 (W3a): Stock > Transfers in the real built shell (owner preview), against a stateful
 * mocked Backend-Core: the tenant's Transfers, one Transfer's page, and "New transfer" (source,
 * destination, a product from the picker with the source's on-hand, a keyed POST, then the new
 * Transfer's page in place of the sheet). RT-1756 (W3b): approve, dispatch, receive and close on the
 * record page, each keyed, the stock moves confirmed first. No sideways scroll and 44px targets at 390; axe in light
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
        statusQuantities: [{ inventoryStatus: "sellable", quantity: "36.0000" }],
        // RT-1806 D2: only 2 available to sell, so approving 3 says so (and still approves).
        availability: {
          primaryLocationId: "loc-main",
          primarySellable: "36.0000",
          expiredTrackedSellable: "0.0000",
          activeReserved: "34.0000",
          safetyProtection: "0.0000",
          availableToSell: "2.0000",
          inTransitInbound: "0.0000",
          inTransitOutbound: "0.0000",
          onOrder: null,
        },
      }),
    );
  });
  await page.route(/\/stock-levels(\?.*)?$/, (r) => {
    const productId = new URL(r.request().url()).pathname.split("/").slice(-2)[0];
    return r.fulfill(json({ productId, tenantLevel: null, storeLevels: [] }));
  });
  await page.route(new RegExp(`${INV}/shipment-transfers(\\?.*)?$`), (r) => {
    if (r.request().method() === "POST") {
      const body = JSON.parse(r.request().postData() ?? "{}");
      const made = transfer(T_NEW, {
        state: "draft",
        sourceStoreId: body.sourceStoreId,
        destinationStoreId: body.destinationStoreId,
        reason: body.reason ?? null,
        lines: (body.lines ?? []).map(
          (l: { tenantProductRef: string; quantity: string; stockingUnit: string }, i: number) => ({
            id: `0190f000-0000-7000-8000-00000000d${String(i).padStart(3, "0")}`,
            lineSeq: i + 1,
            tenantProductRef: l.tenantProductRef,
            stockingUnit: l.stockingUnit,
            trackingIdentityId: null,
            quantity: l.quantity,
            dispatchedQuantity: "0",
            receivedQuantity: "0",
            shortClosedQuantity: "0",
            inTransitQuantity: "0",
            dispatchMovementId: null,
          }),
        ),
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
  // RT-1756: each action moves the Transfer as the server would, so the next read shows it.
  await page.route(
    new RegExp(`${INV}/shipment-transfers/[^/?]+/(approve|dispatch|receipts|close|cancel)$`),
    (r) => {
      const parts = new URL(r.request().url()).pathname.split("/");
      const tail = parts.pop() ?? "";
      const id = parts.pop() ?? "";
      const row = rows.get(id) as ReturnType<typeof transfer> | undefined;
      if (!row) return r.fulfill(json({ error: { code: "not_found" } }, 404));
      if (r.request().method() === "GET") return r.fulfill(json({ items: [], nextCursor: null }));
      const at = { by: ME, at: "2026-12-10T10:00:00Z" };
      const lines = row.lines as unknown as Record<string, string>[];
      const next: Record<string, Record<string, unknown>> = {
        approve: { state: "approved", approval: at },
        dispatch: {
          state: "in_transit",
          dispatch: at,
          lines: lines.map((l) => ({
            ...l,
            dispatchedQuantity: l.quantity,
            inTransitQuantity: l.quantity,
          })),
        },
        receipts: {
          state: "received",
          receiptCount: row.receiptCount + 1,
          lines: lines.map((l) => ({ ...l, receivedQuantity: l.quantity, inTransitQuantity: "0" })),
        },
        close: { state: "closed", closure: at },
        cancel: { state: "cancelled" },
      };
      const done = { ...row, ...(next[tail] ?? {}) };
      rows.set(id, done as ReturnType<typeof transfer>);
      return r.fulfill(json(done));
    },
  );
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

  test("lifecycle: approve, dispatch, receive and close, each keyed; stock moves ask first", async ({
    page,
  }) => {
    const calls = await mockTransfers(page);
    await page.goto(LIST);
    await page.locator("#d-transfer-new").click();
    const sheet = page.getByRole("dialog");
    const selects = sheet.locator(".d-prod-editfields select");
    await expect(selects.nth(0).locator(`option[value="${STORE}"]`)).toBeAttached();
    await selects.nth(0).selectOption(STORE);
    await expect(selects.nth(1).locator(`option[value="${OTHER}"]`)).toBeAttached();
    await selects.nth(1).selectOption(OTHER);
    await sheet.locator("input[type=search]").fill("oil");
    await sheet.locator(".d-count-searchrow .d-btn").click();
    await sheet.locator(".d-transfer-results .d-btn").first().click();
    await expect(sheet.locator(".d-transfer-figures")).toBeVisible();
    await sheet.locator("input[inputmode=decimal]").fill("3");
    await page.locator(".d-prod-drawer__f .d-btn--primary").click();
    await expect(page).toHaveURL(new RegExp(`${LIST}/${T_NEW}$`));
    const step = async (opener: string, confirms: boolean, fill?: () => Promise<void>) => {
      await page.locator(opener).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      if (fill) await fill();
      await page.locator(".d-prod-drawer__f .d-btn--primary").click();
      if (confirms) {
        const ask = page.getByRole("alertdialog");
        await expect(ask.getByTestId("transfer-confirm-lines")).toContainText("3");
        await ask.locator(".d-btn--primary").click();
      }
      await expect(page.getByRole("dialog")).toHaveCount(0);
    };
    await step("#d-transfer-approve", true, async () => {
      // RT-1806 D2: the hint names the short product; the approve below still goes through.
      await expect(page.getByRole("dialog").locator(".d-approve-warn li")).toHaveCount(1);
    });
    await step("#d-transfer-dispatch", true);
    await step("#d-transfer-receive", true, async () => {
      await page.getByRole("dialog").locator("input[inputmode=decimal]").first().fill("3");
    });
    await step("#d-transfer-close", false);
    await expect(page.locator("#d-transfer-actions-h")).toBeVisible();
    const tails = calls.map((c) => c.url.split("/").pop());
    expect(tails).toEqual(["shipment-transfers", "approve", "dispatch", "receipts", "close"]);
    expect(new Set(calls.map((c) => c.key)).size).toBe(5);
    expect(JSON.parse(calls[3]?.body ?? "{}").lines[0].quantity).toBe("3");
  });

  test("each list cell sits under its own header, and a worded date keeps the page direction (RT-1801)", async ({
    page,
    appLocale,
  }) => {
    await mockTransfers(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(LIST);
    const table = page.getByRole("table");
    await expect(table.locator("tbody tr").first()).toBeVisible();
    const headers = table.locator("thead th");
    const cells = table.locator("tbody tr").first().locator("td, th");
    const columns = await headers.count();
    await expect(cells).toHaveCount(columns);
    for (let i = 0; i < columns; i++) {
      const h = await headers.nth(i).boundingBox();
      const d = await cells.nth(i).boundingBox();
      expect(h && d, `column ${i}`).toBeTruthy();
      if (!h || !d) continue;
      // The same column: the cell's box lies within its header's (1px rounding).
      expect(Math.abs(h.x - d.x), `column ${i} x`).toBeLessThanOrEqual(1);
      expect(Math.abs(h.width - d.width), `column ${i} width`).toBeLessThanOrEqual(1);
    }
    // The row's date (its row header) is the worded date this checks.
    const dir = await table
      .locator("tbody .d-tnum")
      .first()
      .evaluate((el) => getComputedStyle(el).direction);
    expect(dir).toBe(appLocale === "ar" ? "rtl" : "ltr");
  });

  test("a Transfer's page shows its lines as the server sent them", async ({ page }) => {
    await mockTransfers(page);
    await page.goto(DETAIL);
    const line = page.getByTestId("transfer-line");
    await expect(line).toHaveCount(1);
    await expect(line.getByRole("cell", { name: "6", exact: true })).toBeVisible();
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
      for (const path of [LIST, NEW, DETAIL, `${DETAIL}?panel=transfer-receive`]) {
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
                "main a, main button, main select, main input, main textarea, [data-ui=vnext] .d-prod-drawer button, [data-ui=vnext] .d-prod-drawer select, [data-ui=vnext] .d-prod-drawer input, [data-ui=vnext] .d-prod-drawer textarea",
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
      for (const path of [LIST, NEW, DETAIL, `${DETAIL}?panel=transfer-receive`]) {
        await page.goto(path);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `transfers ${path} ${theme} ${appLocale}`);
      }
    });
  }
});

/** One Reorder row for the second store: trusted, 14 kg suggested (RTV-65). */
async function mockSuggestion(page: Page): Promise<void> {
  const window = { from: "2026-11-12", to: "2026-12-09" };
  const row = {
    storeId: OTHER,
    storeName: "Alexandria Corniche",
    storeStatus: "active",
    productId: P1,
    productName: "Olive oil 1L",
    stockingUnit: "kg",
    sellableOnHand: "10.0000",
    inboundInTransit: "4.0000",
    unitsSold: "56.0000",
    unitMismatchLines: 0,
    window,
    coveredDays: 28,
    shortHistory: false,
    velocityPerDay: "2.0000",
    trust: {
      state: "trusted",
      reason: null,
      salesLowerStock: true,
      lastCountedAt: "2026-12-01T08:00:00Z",
    },
    coverState: "ok",
    daysOfCover: "5.0",
    askedButUnavailable: { events: 0, quantityRequested: 0 },
    velocityMayUnderstate: false,
    suggestedQuantity: "14.0000",
  };
  await page.route(/\/api\/v1\/inventory\/reorder-suggestions(\?|$)/, (r) =>
    r.fulfill(
      json({
        rows: [row],
        nextCursor: null,
        asOf: "2026-12-10T08:30:00Z",
        targetCoverDays: 14,
        window,
        completeness: "received_only",
        gaps: ["terminals_may_hold_unsent_sales"],
        salesLowerStock: true,
      }),
    ),
  );
}

test.describe("VNext Stock: a Reorder suggestion to a draft transfer (RTV-65)", () => {
  test.use({ deviceScaleFactor: SHOTS ? 2 : 1 });
  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    test(`by keyboard: filled in, the person picks the source, one draft, ${w}px`, async ({
      page,
      appLocale,
    }) => {
      const t = tFor(appLocale);
      const calls = await mockTransfers(page);
      await mockSuggestion(page);
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/next/stock/reorder");
      const link = page.getByRole("button", {
        name: t("reorder.draft.openFor", {
          product: "Olive oil 1L",
          store: "Alexandria Corniche",
        }),
      });
      await expect(link).toBeVisible();
      if (SHOTS) {
        await link.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${SHOTS}/draft-row-${w}-${appLocale}.png` });
      }
      if (w === 390) expect(await smallTargets(page), "row targets at 390").toEqual([]);
      await link.focus();
      await page.keyboard.press("Enter");
      const sheet = page.getByRole("dialog");
      await expect(sheet.getByText(t("transfers.create.proposal.title"))).toBeVisible();
      const selects = sheet.locator(".d-prod-editfields select");
      await expect(selects.nth(1)).toHaveValue(OTHER);
      await expect(selects.nth(0)).toHaveValue("");
      await expect(sheet.locator("input[inputmode=decimal]")).toHaveValue("14");
      expect(await sideways(page), `at ${w}px`).toBeLessThanOrEqual(0);
      if (w === 390) expect(await smallTargets(page), "sheet targets at 390").toEqual([]);
      await expectNoAxeViolations(page, `draft from reorder ${w} ${appLocale}`);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/draft-sheet-${w}-${appLocale}.png` });
      expect(calls).toHaveLength(0);
      await selects.nth(0).selectOption(STORE);
      await expect(sheet.locator(".d-transfer-figures")).toBeVisible();
      await page.locator(".d-prod-drawer__f .d-btn--primary").click();
      await expect(page).toHaveURL(new RegExp(`${LIST}/${T_NEW}$`));
      // One create and nothing after it: the page never approves or dispatches.
      expect(calls.map((x) => new URL(x.url).pathname)).toEqual([`${INV}/shipment-transfers`]);
      expect(JSON.parse(calls[0]?.body ?? "{}")).toMatchObject({
        sourceStoreId: STORE,
        destinationStoreId: OTHER,
        lines: [{ tenantProductRef: P1, quantity: "14", stockingUnit: "kg" }],
      });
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
        ["receive", `${DETAIL}?panel=transfer-receive`],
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
