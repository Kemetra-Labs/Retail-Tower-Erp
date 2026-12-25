import { eInvoice, eInvoiceLine } from "../unit/einvoice-fixtures";
import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi, store } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1759 (W6a): Stock > Purchasing in the real built shell (owner preview), against a stateful
 * mocked Backend-Core: a store's goods receipts (the server's totals; items open under a row), and
 * "Receive goods" and "Return to a supplier" in the side sheet, each confirmed (store, supplier,
 * item count, the total as typed) before one keyed request. No sideways scroll and 44px targets at
 * 390; axe in light and dark. `PURCHASING_SHOTS_DIR` writes review screenshots. Access for other
 * roles is in tests/unit/vnext-purchasing.test.tsx.
 */
const SHOTS = process.env.PURCHASING_SHOTS_DIR;
const BASE = `/api/v1/purchasing/stores/${STORE}`;
const SUPPLIER = "0190f000-0000-7000-8000-00000000d001";
const PRODUCT = "0190f000-0000-7000-8000-0000000009b1";
const R1 = "0190f000-0000-7000-8000-00000000f001";
const REQUEST = "0190f000-0000-7000-8000-00000000e0ff";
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
  active_store: { id: STORE, name: store.name },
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
type Call = { path: string; body: string | null; key: string | null };

function receipt(id: string, quantity: string) {
  return {
    receiptId: id,
    storeId: STORE,
    supplierId: SUPPLIER,
    supplierName: "Nile Foods",
    businessDate: "2026-12-09",
    recordedAt: "2026-12-09T10:00:00Z",
    supplierDeliveryNote: "DN-7",
    note: null,
    currencyCode: "EGP",
    lines: [
      {
        lineRef: `${id}-l1`,
        tenantProductRef: PRODUCT,
        productName: "Olive oil 1L",
        quantity,
        stockingUnit: "bottle",
        unitCost: "55.5",
        lineCost: "555.000000",
        returnedQuantity: "0",
      },
    ],
    totalCost: "555.000000",
    billing: "unbilled",
    invoiceId: null,
    posting: { status: "posted" },
  };
}

const NEW_SUPPLIER = "0190f000-0000-7000-8000-00000000d002";
function supplierRow(supplierId: string, name: string, version: number) {
  return {
    supplierId,
    name,
    taxRegistrationNumber: null,
    phone: null,
    defaultPaymentTermsDays: 30,
    note: null,
    active: true,
    version,
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-01T10:00:00Z",
    erpMirror: "not_enabled",
  };
}

async function mockPurchasing(page: Page): Promise<Call[]> {
  const calls: Call[] = [];
  const receipts = [receipt(R1, "10")];
  const returns: unknown[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/purchasing/") && ["POST", "PATCH"].includes(r.method())) {
      calls.push({
        path: new URL(r.url()).pathname,
        body: r.postData(),
        key: r.headers()["idempotency-key"] ?? null,
      });
    }
  });
  await mockRealisticApi(page, ctx);
  const suppliers = [supplierRow(SUPPLIER, "Nile Foods", 1)];
  await page.route(/\/api\/v1\/purchasing\/suppliers(\?.*)?$/, (r) => {
    if (r.request().method() === "POST") {
      const made = supplierRow(NEW_SUPPLIER, JSON.parse(r.request().postData() ?? "{}").name, 1);
      suppliers.push(made);
      return r.fulfill(json(made, 201));
    }
    return r.fulfill(json({ items: suppliers }));
  });
  await page.route(/\/api\/v1\/purchasing\/suppliers\/[^/?]+$/, (r) => {
    const id = new URL(r.request().url()).pathname.split("/").pop();
    const at = suppliers.findIndex((x) => x.supplierId === id);
    if (at < 0) return r.fulfill(json({ error: { code: "not_found" } }, 404));
    if (r.request().method() === "PATCH") {
      const body = JSON.parse(r.request().postData() ?? "{}");
      suppliers[at] = { ...suppliers[at], ...body, version: suppliers[at].version + 1 };
    }
    return r.fulfill(json(suppliers[at]));
  });
  await page.route("**/api/v1/catalog/products?**", (r) =>
    r.fulfill(
      json({
        items: [
          { productId: PRODUCT, name: "Olive oil 1L", primarySku: "OIL-1", trackingMode: "none" },
        ],
        nextCursor: null,
      }),
    ),
  );
  await page.route(new RegExp(`${BASE}/goods-receipts(\\?.*)?$`), (r) => {
    if (r.request().method() === "POST") {
      const made = receipt("0190f000-0000-7000-8000-00000000f0ff", "3");
      receipts.unshift(made);
      return r.fulfill(json(made, 201));
    }
    return r.fulfill(json({ items: receipts }));
  });
  // RTV-46: the form asks for a return; the shop's rule lets this one be recorded at once.
  await page.route(new RegExp(`${BASE}/supplier-return-requests$`), (r) => {
    const body = JSON.parse(r.request().postData() ?? "{}");
    const made = {
      returnId: "0190f000-0000-7000-8000-00000000f1ff",
      storeId: STORE,
      receiptId: body.receiptId,
      supplierId: SUPPLIER,
      supplierName: "Nile Foods",
      businessDate: body.businessDate,
      recordedAt: "2026-12-10T10:00:00Z",
      reason: body.reason,
      currencyCode: "EGP",
      lines: [
        {
          lineRef: "x1",
          receiptLineRef: `${R1}-l1`,
          tenantProductRef: PRODUCT,
          productName: "Olive oil 1L",
          quantity: body.lines[0].quantity,
          stockingUnit: "bottle",
          unitCost: "55.5",
          lineCost: "111.000000",
        },
      ],
      totalCost: "111.000000",
      posting: { status: "pending" },
    };
    returns.unshift(made);
    const { returnId } = made;
    return r.fulfill(json({ requestId: REQUEST, state: "recorded", returnId }, 201));
  });
  await page.route(new RegExp(`${BASE}/supplier-returns(\\?.*)?$`), (r) => {
    return r.fulfill(json({ items: returns }));
  });
  return calls;
}

const RECEIPTS = "/next/stock/purchasing/receipts";
const RETURNS = "/next/stock/purchasing/returns";
const RECEIVE = `${RECEIPTS}?panel=receipt-new`;
const RETURN = `${RETURNS}?panel=return-new`;
const SUPPLIERS = "/next/stock/purchasing/suppliers";
const SUPPLIER_NEW = `${SUPPLIERS}?panel=supplier-new`;
const SUPPLIER_EDIT = `${SUPPLIERS}?panel=supplier-edit:${SUPPLIER}`;

test.describe("VNext Stock: purchasing (owner)", () => {
  test("receipts list, items under a row, and a confirmed keyed receive", async ({ page }) => {
    const calls = await mockPurchasing(page);
    await page.goto(RECEIPTS);
    const row = page.getByTestId("receipt-row");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("555.00 EGP");
    await row.locator("button[aria-expanded]").click();
    await expect(page.locator(".d-purchase-lines")).toContainText("10 bottle");
    await page.locator("#d-receipt-new").click();
    const sheet = page.getByRole("dialog");
    await sheet.locator("select").first().selectOption(SUPPLIER);
    await sheet.locator("input[type=search]").fill("oil");
    await sheet.locator("input[type=search]").press("Enter");
    await sheet.locator(".d-transfer-results button").click();
    const fields = sheet.getByTestId("receipt-line").locator("input");
    await fields.nth(0).fill("3");
    await fields.nth(1).fill("bottle");
    await fields.nth(2).fill("10");
    await sheet.locator("button[type=submit]").click();
    const ask = page.getByRole("alertdialog");
    await expect(ask.getByTestId("purchasing-confirm")).toContainText("30.00");
    await ask.locator(".d-btn--primary").click();
    await expect(page).toHaveURL(new RegExp(`${RECEIPTS}$`));
    await expect(page.getByTestId("receipt-row")).toHaveCount(2);
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe(`${BASE}/goods-receipts`);
    expect(calls[0].key).toMatch(/^[\x21-\x7E]{16,128}$/);
    expect(JSON.parse(calls[0].body ?? "{}").lines).toEqual([
      { tenantProductRef: PRODUCT, quantity: "3", stockingUnit: "bottle", unitCost: "10" },
    ]);
  });

  test("RTV-79: a refused receipt is sent to ERPNext again after a confirmation", async ({
    page,
    appLocale,
  }) => {
    const WORK_ITEM = "0190f000-0000-7000-8000-00000000b001";
    await mockPurchasing(page);
    let posting: Record<string, unknown> = {
      status: "rejected",
      reason: "unmapped_item",
      updatedAt: "2026-12-09T10:05:00Z",
      resendRef: WORK_ITEM,
    };
    await page.route(new RegExp(`${BASE}/goods-receipts(\\?.*)?$`), (r) =>
      r.fulfill(json({ items: [{ ...receipt(R1, "10"), posting }] })),
    );
    const keys: (string | undefined)[] = [];
    await page.route(`**/erpnext-reconciliation/postings/${WORK_ITEM}/repair`, (r) => {
      keys.push(r.request().headers()["idempotency-key"]);
      posting = { status: "pending", updatedAt: "2026-12-09T11:00:00Z" };
      return r.fulfill(json({ outcome: "eligible_again" }, 201));
    });
    const name = appLocale === "ar" ? /^أعِد الإرسال إلى ERPNext/ : /^Send to ERPNext again/;
    await page.goto(RECEIPTS);
    const send = page.getByTestId("receipt-row").getByRole("button", { name });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(send).toBeVisible();
      if (width === 390) {
        const box = await send.boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/resend-${appLocale}-${width}.png` });
    }
    await expectNoAxeViolations(page, `refused receipt ${appLocale}`);
    await send.click();
    const ask = page.getByRole("alertdialog");
    await expect(ask).toBeVisible();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/resend-${appLocale}-ask.png` });
    expect(keys).toHaveLength(0);
    await ask.locator(".d-btn--primary").click();
    await expect(send).toHaveCount(0);
    const answer = page.locator("output:has(.d-note)");
    await expect(answer).toContainText("Nile Foods");
    await expect(answer).toBeFocused();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/resend-${appLocale}-sent.png` });
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^[\x21-\x7E]{16,128}$/);
  });

  test("RTV-115: an e-invoice fills in the receipt, and its open items stay in view", async ({
    page,
    appLocale,
  }) => {
    const calls = await mockPurchasing(page);
    // The search also answers names: this product does not hold the second item's code.
    await page.route(`**/api/v1/catalog/products/${PRODUCT}`, (r) =>
      r.fulfill(json({ summary: {}, identifiers: [], storeOverrides: [] })),
    );
    const uploads: string[] = [];
    page.on("request", (r) => {
      if (r.postData()?.includes("invoiceLines")) uploads.push(r.url());
    });
    await page.goto(RECEIPTS);
    await page.locator("#d-receipt-new").click();
    const sheet = page.getByRole("dialog");
    await sheet.locator("input[type=file]").setInputFiles({
      name: "invoice.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify(
          eInvoice({
            extraDiscountAmount: 5,
            invoiceLines: [
              eInvoiceLine({ itemType: "EGS", itemCode: "OIL-1" }),
              eInvoiceLine({ description: "شاي 250 جم", unitType: "CT", quantity: 2 }),
            ],
          }),
        ),
      ),
    });
    await expect(sheet.getByTestId("invoice-filled")).toContainText("INV-77");
    await expect(sheet.getByTestId("receipt-line")).toHaveCount(1);
    const open = sheet.getByTestId("invoice-open-line");
    await expect(open).toHaveCount(1);
    await open.locator("button[aria-expanded]").click();
    await expectNoAxeViolations(page, `receipt from an e-invoice ${appLocale}`);
    for (const [w, h] of [
      [1440, 1400],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      const cramped = await sheet.evaluate((el, narrow) => {
        const wide = [el, ...el.querySelectorAll<HTMLElement>("section, li")].some(
          (x) => x.scrollWidth - x.clientWidth > 1,
        );
        const small = [...el.querySelectorAll<HTMLElement>("section button, section input")]
          .filter((x) => x.offsetParent !== null)
          .filter((x) => x.getBoundingClientRect().height < 44);
        return { wide, small: narrow ? small.map((x) => x.textContent) : [] };
      }, w === 390);
      expect(cramped, `at ${w}px`).toEqual({ wide: false, small: [] });
      if (SHOTS) {
        await sheet.locator("section").first().scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${SHOTS}/einvoice-${appLocale}-${w}.png` });
      }
    }
    await sheet.getByTestId("receipt-line").locator("input").nth(1).fill("bottle");
    await sheet.locator("select").first().selectOption(SUPPLIER);
    await sheet.locator("button[type=submit]").click();
    await page.getByRole("alertdialog").locator(".d-btn--primary").click();
    await expect(page).toHaveURL(new RegExp(`${RECEIPTS}$`));
    expect(JSON.parse(calls[0].body ?? "{}")).toMatchObject({
      supplierDeliveryNote: "INV-77",
      lines: [
        { tenantProductRef: PRODUCT, quantity: "10", stockingUnit: "bottle", unitCost: "55.5" },
      ],
    });
    expect(uploads).toEqual([]);
  });

  test("a return against a receipt, confirmed with its costs", async ({ page }) => {
    const calls = await mockPurchasing(page);
    await page.goto(RETURNS);
    await page.locator("#d-return-new").click();
    const sheet = page.getByRole("dialog");
    const selects = sheet.locator("select");
    await selects.nth(0).selectOption(R1);
    await selects.nth(1).selectOption("damaged");
    await sheet.getByTestId("return-line").locator("input").fill("2");
    await sheet.locator("input[type=checkbox]").check();
    await sheet.locator("button[type=submit]").click();
    const ask = page.getByRole("alertdialog");
    await expect(ask.getByTestId("purchasing-confirm")).toContainText("111.00 EGP");
    await ask.locator(".d-btn--primary").click();
    await expect(page.getByTestId("return-row")).toHaveCount(1);
    expect(JSON.parse(calls[0].body ?? "{}")).toMatchObject({
      receiptId: R1,
      reason: "damaged",
      goodsLeft: true,
      lines: [{ receiptLineRef: `${R1}-l1`, quantity: "2" }],
    });
  });

  test("suppliers: add one with a key, then edit one with the version read", async ({
    page,
    appLocale,
  }) => {
    const ar = appLocale === "ar";
    const nameLabel = ar ? /^اسم المورّد/ : /^Supplier name/;
    const phoneLabel = ar ? /^الهاتف/ : /^Phone/;
    const calls = await mockPurchasing(page);
    await page.goto(SUPPLIERS);
    await expect(page.getByTestId("supplier-row")).toHaveCount(1);
    await page.locator("#d-supplier-new").click();
    const sheet = page.getByRole("dialog");
    await sheet.getByLabel(nameLabel).fill("Delta Oils");
    await sheet.locator("button[type=submit]").click();
    await expect(page).toHaveURL(new RegExp(`${SUPPLIERS}$`));
    await expect(page.getByTestId("supplier-row")).toHaveCount(2);
    await page.locator(`#d-supplier-edit-${SUPPLIER}`).click();
    const edit = page.getByRole("dialog");
    await expect(edit.getByLabel(nameLabel)).toHaveValue("Nile Foods");
    await edit.getByLabel(phoneLabel).fill("0100");
    await edit.locator("button[type=submit]").click();
    await expect(page).toHaveURL(new RegExp(`${SUPPLIERS}$`));
    expect(calls).toHaveLength(2);
    expect(calls[0].path).toBe("/api/v1/purchasing/suppliers");
    expect(JSON.parse(calls[0].body ?? "{}")).toMatchObject({ name: "Delta Oils" });
    expect(calls[0].key).toMatch(/^[\x21-\x7E]{16,128}$/);
    expect(calls[1].path).toBe(`/api/v1/purchasing/suppliers/${SUPPLIER}`);
    expect(JSON.parse(calls[1].body ?? "{}")).toMatchObject({ phone: "0100", version: 1 });
  });

  test("no sideways scroll, and 44px targets at 390", async ({ page }) => {
    await mockPurchasing(page);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of [
        RECEIPTS,
        RETURNS,
        RECEIVE,
        RETURN,
        SUPPLIERS,
        SUPPLIER_NEW,
        SUPPLIER_EDIT,
      ]) {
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
                "main a, main button, main select, main input, [data-ui=vnext] .d-prod-drawer button, [data-ui=vnext] .d-prod-drawer input, [data-ui=vnext] .d-prod-drawer select",
              ),
            ]
              .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
              // A checkbox's tap target is its whole .d-check label, not the 24px box.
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
      await mockPurchasing(page);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const path of [
        RECEIPTS,
        RETURNS,
        RECEIVE,
        RETURN,
        SUPPLIERS,
        SUPPLIER_NEW,
        SUPPLIER_EDIT,
      ]) {
        await page.goto(path);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `purchasing ${path} ${theme} ${appLocale}`);
      }
    });
  }
});

const ORDERS = "/next/stock/purchasing/orders";
const ORDER = "0190f000-0000-7000-8000-00000000a001";

/** RTV-59: purchase orders switched on, over the purchasing mock. */
async function mockOrders(page: Page): Promise<Call[]> {
  const calls = await mockPurchasing(page);
  const orders: Record<string, unknown>[] = [];
  const order = (status: string, received: string, left: string) => ({
    orderId: ORDER,
    storeId: STORE,
    supplierId: SUPPLIER,
    supplierName: "Nile Foods",
    orderDate: "2026-12-09",
    expectedDate: null,
    recordedAt: "2026-12-09T10:00:00Z",
    currencyCode: "EGP",
    status,
    lines: [
      {
        lineRef: `${ORDER}-l1`,
        tenantProductRef: PRODUCT,
        productName: "Olive oil 1L",
        quantity: "10",
        stockingUnit: "bottle",
        unitCost: "55.5",
        lineCost: "555.000000",
        receivedQuantity: received,
        onTheWayQuantity: left,
      },
    ],
    totalCost: "555.000000",
    endedAt: null,
    erpPosting: "not_sent",
  });
  const onTheWay = () => orders.filter((o) => ["open", "partly_received"].includes(`${o.status}`));
  await page.route("**/api/v1/purchasing/settings/purchase-orders", (r) =>
    r.fulfill(json({ enabled: true, changedAt: null, changedBy: null })),
  );
  await page.route(new RegExp(`${BASE}/purchase-orders(\\?.*)?$`), (r) => {
    if (r.request().method() === "POST") {
      orders.unshift(order("open", "0", "10"));
      return r.fulfill(json(orders[0], 201));
    }
    return r.fulfill(json({ items: onTheWay() }));
  });
  await page.route(`**/api/v1/purchasing/purchase-orders/${ORDER}`, (r) =>
    r.fulfill(json(orders[0])),
  );
  await page.route(`**/api/v1/purchasing/purchase-orders/${ORDER}/close`, (r) => {
    orders[0] = { ...order("closed", "4", "0"), endedAt: "2026-12-10T10:00:00Z" };
    return r.fulfill(json(orders[0]));
  });
  // A receipt that names the order moves it on; the purchasing mock still answers the request.
  await page.route(new RegExp(`${BASE}/goods-receipts(\\?.*)?$`), (r) => {
    if (r.request().method() === "POST") orders[0] = order("partly_received", "4", "6");
    return r.fallback();
  });
  return calls;
}

test.describe("VNext Stock: purchase orders (owner)", () => {
  test("create, see it on the way, receive part of it, close the rest", async ({
    page,
    appLocale,
  }) => {
    const calls = await mockOrders(page);
    await page.goto(ORDERS);
    await expect(page.getByTestId("orders-plain")).toContainText("ERPNext");
    await expect(page.getByTestId("order-row")).toHaveCount(0);

    await page.locator("#d-order-new").click();
    const sheet = page.getByRole("dialog");
    await sheet.locator("select").first().selectOption(SUPPLIER);
    await sheet.locator("input[type=search]").fill("oil");
    await sheet.locator("input[type=search]").press("Enter");
    await sheet.locator(".d-transfer-results button").click();
    const fields = sheet.getByTestId("order-line").locator("input");
    await fields.nth(0).fill("10");
    await fields.nth(1).fill("bottle");
    await fields.nth(2).fill("55.5");
    await sheet.locator("button[type=submit]").click();
    await page.getByRole("alertdialog").locator(".d-btn--primary").click();
    await expect(page).toHaveURL(new RegExp(`${ORDERS}$`));
    const row = page.getByTestId("order-row");
    await expect(row).toHaveCount(1);
    await row.locator("button[aria-expanded]").click();
    await expect(page.getByTestId("order-quantities")).toContainText("10 bottle");

    await page.locator(`#d-order-open-${ORDER}`).click();
    await page.locator("#d-order-receive").click();
    const receive = page.getByRole("dialog");
    const receiptFields = receive.getByTestId("receipt-line").locator("input");
    await expect(receiptFields.nth(0)).toHaveValue("10");
    await receiptFields.nth(0).fill("4");
    await receive.locator("button[type=submit]").click();
    await page.getByRole("alertdialog").locator(".d-btn--primary").click();
    await expect.poll(() => calls.length).toBe(2);
    expect(JSON.parse(calls[1].body ?? "{}")).toMatchObject({
      purchaseOrderId: ORDER,
      lines: [{ orderLineRef: `${ORDER}-l1`, quantity: "4", unitCost: "55.5" }],
    });

    // The receipt sheet goes back to the order first; navigating meanwhile aborts the load.
    await expect(page).toHaveURL(new RegExp(`panel=order(:|%3A)${ORDER}`));
    await page.goto(`${ORDERS}?panel=order:${ORDER}`);
    const close = appLocale === "ar" ? "لا ننتظر المزيد" : "Nothing more expected";
    await page.getByRole("button", { name: close }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: close }).click();
    await expect(page).toHaveURL(new RegExp(`${ORDERS}$`));
    await expect(page.getByTestId("order-row")).toHaveCount(0);
    expect(calls.map((c) => c.path)).toEqual([
      `${BASE}/purchase-orders`,
      `${BASE}/goods-receipts`,
      `/api/v1/purchasing/purchase-orders/${ORDER}/close`,
    ]);
    for (const call of calls) expect(call.key).toMatch(/^[\x21-\x7E]{16,128}$/);
  });

  test("orders: no sideways scroll at 390, and axe finds nothing", async ({ page, appLocale }) => {
    await mockOrders(page);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of [ORDERS, `${ORDERS}?panel=order-new`]) {
      await page.goto(path);
      await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
      await page.waitForLoadState("networkidle");
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(over, path).toBeLessThanOrEqual(0);
      await expectNoAxeViolations(page, `purchase orders ${path} ${appLocale}`);
    }
  });
});

test("review screenshots: purchasing at 1440, 1024 and 390", async ({ page, appLocale }) => {
  test.skip(!SHOTS, "PURCHASING_SHOTS_DIR not set");
  test.setTimeout(300_000);
  await mockPurchasing(page);
  for (const theme of ["light", "dark"] as const) {
    await page.goto(RECEIPTS);
    await page.evaluate((t) => window.localStorage.setItem("rt.theme.v1:user:u1", t), theme);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const [name, path] of [
        ["receipts", RECEIPTS],
        ["receive", RECEIVE],
        ["return", RETURN],
        ["suppliers", SUPPLIERS],
        ["supplier-edit", SUPPLIER_EDIT],
      ] as const) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        await page.screenshot({
          path: `${SHOTS}/purchasing-${name}-${w}-${theme}-${appLocale}.png`,
          fullPage: true,
        });
      }
    }
  }
});
