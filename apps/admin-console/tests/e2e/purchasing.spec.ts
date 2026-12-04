import { expectNoAxeViolations } from "./axe";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1693 purchasing E2E against mocked Backend-Core, in both locales (RT-399).
 *
 * J1 (acceptance): receive goods → enter the supplier invoice for that receipt → pay it. A stateful
 *    mock plays the I-10a runtime: it computes the receipt's line costs and total, marks the receipt
 *    billed when the invoice names it, and moves the invoice's outstanding amount when it is paid.
 *    The Console computes none of that; every amount on screen is one the mock returned. Each write
 *    carries its own Idempotency-Key. Posting is `not_enabled`, so the cost notice shows.
 * J2: a store_manager sees suppliers, receive goods and returns only.
 */
const STORE = "0190f5a2-3b4c-7d8e-9f01-0000000000b1";
const SUPPLIER = "0190f5a2-3b4c-7d8e-9f01-0000000000c1";
const WATER = "0190f5a2-3b4c-7d8e-9f01-0000000000e1";
const RECEIPT = "0190f5a2-3b4c-7d8e-9f01-0000000000a1";
const INVOICE = "0190f5a2-3b4c-7d8e-9f01-0000000000a2";
const PAYMENT = "0190f5a2-3b4c-7d8e-9f01-0000000000a3";
const NOW = "2026-12-04T08:00:00.000Z";
const posting = { status: "not_enabled" };

const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

function ctx(role: string) {
  return {
    user: { id: "u1", email: "amal@northstar.eg", display_name: "Amal Saleh" },
    active_tenant: { id: "t1", name: "Northstar Retail" },
    active_store: null,
    active_role_code: role,
    memberships: [
      {
        tenant_id: "t1",
        tenant_name: "Northstar Retail",
        role_code: role,
        store_access_kind: "all",
      },
    ],
  };
}

const supplier = {
  supplierId: SUPPLIER,
  name: "Delta Foods",
  taxRegistrationNumber: "123456789",
  phone: null,
  defaultPaymentTermsDays: 30,
  note: null,
  active: true,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  erpMirror: "not_enabled",
};

const product = {
  productId: WATER,
  name: "Mineral water 1.5L",
  status: "active",
  categoryId: null,
  categoryName: null,
  primarySku: "SKU-0042",
  primaryBarcode: "0012345678905",
  defaultPrice: { amount: "10.5000", currencyCode: "EGP" },
  taxCategory: "standard",
  trackingMode: "none",
  updatedAt: NOW,
};

interface Backend {
  receipts: Record<string, unknown>[];
  invoices: Record<string, unknown>[];
  payments: Record<string, unknown>[];
  writes: { path: string; body: Record<string, unknown>; key?: string }[];
}

type Line = { tenantProductRef: string; quantity: string; stockingUnit: string; unitCost: string };

const money = (n: number) => n.toFixed(2);

function recordReceipt(b: Backend, body: Record<string, unknown>) {
  const lines = (body.lines as Line[]).map((l, i) => ({
    lineRef: `line-${i + 1}`,
    tenantProductRef: l.tenantProductRef,
    productName: product.name,
    quantity: l.quantity,
    stockingUnit: l.stockingUnit,
    unitCost: l.unitCost,
    lineCost: money(Number(l.quantity) * Number(l.unitCost)),
    returnedQuantity: "0",
  }));
  const receipt = {
    receiptId: RECEIPT,
    storeId: STORE,
    supplierId: SUPPLIER,
    supplierName: supplier.name,
    businessDate: body.businessDate,
    recordedAt: NOW,
    supplierDeliveryNote: body.supplierDeliveryNote ?? null,
    note: null,
    currencyCode: "EGP",
    lines,
    totalCost: money(lines.reduce((s, l) => s + Number(l.lineCost), 0)),
    billing: "unbilled",
    invoiceId: null,
    posting,
  };
  b.receipts.push(receipt);
  return json(receipt, 201);
}

function recordInvoice(b: Backend, body: Record<string, unknown>) {
  const chosen = b.receipts.filter((r) =>
    (body.receiptIds as string[]).includes(String(r.receiptId)),
  );
  const net = money(chosen.reduce((s, r) => s + Number(r.totalCost), 0));
  if (net !== body.supplierTotal) {
    return json({ error: { code: "total_mismatch", message: "mismatch" } }, 422);
  }
  for (const r of chosen) {
    r.billing = "billed";
    r.invoiceId = INVOICE;
  }
  const invoice = {
    invoiceId: INVOICE,
    basis: "receipts",
    supplierId: SUPPLIER,
    supplierName: supplier.name,
    supplierInvoiceNumber: body.supplierInvoiceNumber,
    invoiceDate: body.invoiceDate,
    dueDate: body.dueDate,
    recordedAt: NOW,
    receiptIds: body.receiptIds,
    currencyCode: "EGP",
    vatApplies: false,
    netAmount: net,
    vatAmount: null,
    supplierTotal: net,
    lines: [],
    paidAmount: "0.00",
    outstandingAmount: net,
    payment: "unpaid",
    note: null,
    posting,
  };
  b.invoices.push(invoice);
  return json(invoice, 201);
}

function recordPayment(b: Backend, body: Record<string, unknown>) {
  const allocations = body.allocations as { invoiceId: string; amount: string }[];
  for (const a of allocations) {
    const inv = b.invoices.find((i) => i.invoiceId === a.invoiceId);
    if (!inv || Number(a.amount) > Number(inv.outstandingAmount)) {
      return json({ error: { code: "over_allocated", message: "over" } }, 422);
    }
    inv.paidAmount = money(Number(inv.paidAmount) + Number(a.amount));
    inv.outstandingAmount = money(Number(inv.outstandingAmount) - Number(a.amount));
    inv.payment = Number(inv.outstandingAmount) === 0 ? "paid" : "partly_paid";
  }
  const payment = {
    paymentId: PAYMENT,
    supplierId: SUPPLIER,
    supplierName: supplier.name,
    businessDate: body.businessDate,
    recordedAt: NOW,
    method: body.method,
    storeId: null,
    currencyCode: "EGP",
    amount: body.amount,
    reference: body.reference ?? null,
    allocations,
    note: null,
    posting,
  };
  b.payments.push(payment);
  return json(payment, 201);
}

function read(b: Backend, path: string, query: URLSearchParams) {
  if (path.endsWith("/suppliers")) return json({ items: [supplier] });
  if (path.endsWith("/goods-receipts")) {
    const billing = query.get("billing");
    return json({ items: b.receipts.filter((r) => !billing || r.billing === billing) });
  }
  if (path.endsWith("/supplier-invoices")) {
    const payment = query.get("payment");
    return json({ items: b.invoices.filter((i) => !payment || i.payment === payment) });
  }
  if (path.endsWith("/supplier-payments")) return json({ items: b.payments });
  if (path.endsWith("/supplier-returns")) return json({ items: [] });
  return json({ error: { code: "not_found", message: "Not Found" } }, 404);
}

async function mockBackend(page: Page, role = "owner"): Promise<Backend> {
  const b: Backend = { receipts: [], invoices: [], payments: [], writes: [] };
  await page.route("**/api/v1/**", (r) => r.fulfill(json({})));
  await page.route("**/api/v1/context/me", (r) => r.fulfill(json(ctx(role))));
  await page.route("**/api/v1/stores", (r) =>
    r.fulfill(json([{ id: STORE, code: "MAA", name: "Maadi" }])),
  );
  await page.route("**/api/v1/catalog/products?**", (r) =>
    r.fulfill(json({ items: [product], nextCursor: null })),
  );
  await page.route("**/api/v1/purchasing/**", (r) => {
    const req = r.request();
    const url = new URL(req.url());
    if (req.method() === "GET") return r.fulfill(read(b, url.pathname, url.searchParams));
    const body = req.postDataJSON() as Record<string, unknown>;
    b.writes.push({ path: url.pathname, body, key: req.headers()["idempotency-key"] });
    if (url.pathname.endsWith("/goods-receipts")) return r.fulfill(recordReceipt(b, body));
    if (url.pathname.endsWith("/supplier-invoices")) return r.fulfill(recordInvoice(b, body));
    if (url.pathname.endsWith("/supplier-payments")) return r.fulfill(recordPayment(b, body));
    return r.fulfill(json({ error: { code: "not_found", message: "Not Found" } }, 404));
  });
  return b;
}

test("J1: receive goods → enter the invoice → pay it", async ({ page, t, appLocale }) => {
  const b = await mockBackend(page);

  // 1. Receive goods: 12 cartons of water at 45.50 each.
  await page.goto("/purchasing/receipts");
  await expect(page.locator("html")).toHaveAttribute("dir", appLocale === "ar" ? "rtl" : "ltr");
  await expect(page.getByText(t("purchasing.receipts.empty"))).toBeVisible();
  await page.getByRole("button", { name: t("purchasing.receipts.add") }).click();
  const receive = page.getByRole("dialog", { name: t("purchasing.receipts.addTitle") });
  await receive
    .getByRole("combobox", { name: t("purchasing.field.supplier"), exact: true })
    .selectOption(SUPPLIER);
  await receive.getByLabel(t("purchasing.field.deliveryNote")).fill("DN-77");
  const list = receive.getByRole("listbox", { name: t("catalog.picker.list") });
  await list.getByRole("option", { name: /Mineral water 1\.5L/ }).click();
  await receive.getByLabel(t("purchasing.lines.quantityOf", { product: product.name })).fill("12");
  await receive.getByLabel(t("purchasing.lines.unitOf", { product: product.name })).fill("carton");
  await receive.getByLabel(t("purchasing.lines.costOf", { product: product.name })).fill("45.50");
  await expectNoAxeViolations(page, "receive goods drawer");
  await receive.getByRole("button", { name: t("purchasing.receipts.submit") }).click();
  await expect(receive).toHaveCount(0);
  // The server's total and the unbilled state; posting is off, so the cost notice shows.
  await expect(page.getByRole("cell", { name: /546\.00/ })).toBeVisible();
  await expect(page.getByText(t("purchasing.billing.unbilled")).last()).toBeVisible();
  await expect(page.getByText(t("purchasing.notice.costIncomplete"))).toBeVisible();

  // 2. Enter the supplier invoice for that receipt.
  await page.getByRole("link", { name: t("purchasing.tab.invoices") }).click();
  await page.getByRole("button", { name: t("purchasing.invoices.add") }).click();
  const invoice = page.getByRole("dialog", { name: t("purchasing.invoices.addTitle") });
  await invoice
    .getByRole("combobox", { name: t("purchasing.field.supplier"), exact: true })
    .selectOption(SUPPLIER);
  await invoice.getByLabel(t("purchasing.field.invoiceNumber")).fill("INV-9");
  await invoice
    .getByRole("group", { name: t("purchasing.invoices.receipts") })
    .getByRole("checkbox")
    .check();
  await invoice.getByLabel(t("purchasing.field.supplierTotal")).fill("546.00");
  await expectNoAxeViolations(page, "supplier invoice drawer");
  await invoice.getByRole("button", { name: t("purchasing.invoices.submit") }).click();
  await expect(invoice).toHaveCount(0);
  await expect(page.getByRole("cell", { name: "INV-9" })).toBeVisible();
  await expect(page.getByText(t("purchasing.payment.unpaid")).last()).toBeVisible();

  // 3. Pay it in full by bank transfer.
  await page.getByRole("link", { name: t("purchasing.tab.payments") }).click();
  await page.getByRole("button", { name: t("purchasing.payments.add") }).click();
  const pay = page.getByRole("dialog", { name: t("purchasing.payments.addTitle") });
  await pay
    .getByRole("combobox", { name: t("purchasing.field.supplier"), exact: true })
    .selectOption(SUPPLIER);
  await pay.getByLabel(t("purchasing.payments.payNowOf", { number: "INV-9" })).fill("546.00");
  await expect(pay.getByText(/546\.00/).last()).toBeVisible();
  await expectNoAxeViolations(page, "supplier payment drawer");
  await pay.getByRole("button", { name: t("purchasing.payments.submit") }).click();
  await expect(pay).toHaveCount(0);
  await expect(page.getByText(t("purchasing.method.bank_transfer")).last()).toBeVisible();

  // The invoice is now paid, as the server says.
  await page.getByRole("link", { name: t("purchasing.tab.invoices") }).click();
  await expect(page.getByText(t("purchasing.payment.paid")).last()).toBeVisible();

  // The wire: three writes, each with its own key; the invoice claims no VAT; the payment amount
  // is the sum of its allocations.
  expect(b.writes.map((w) => w.path.split("/").pop())).toEqual([
    "goods-receipts",
    "supplier-invoices",
    "supplier-payments",
  ]);
  expect(new Set(b.writes.map((w) => w.key)).size).toBe(3);
  expect(b.writes[0]?.path).toContain(`/stores/${STORE}/`);
  expect(b.writes[0]?.body.lines).toEqual([
    { tenantProductRef: WATER, quantity: "12", stockingUnit: "carton", unitCost: "45.50" },
  ]);
  expect(b.writes[1]?.body).toMatchObject({
    basis: "receipts",
    receiptIds: [RECEIPT],
    vatApplies: false,
    supplierTotal: "546.00",
  });
  expect(b.writes[2]?.body).toMatchObject({
    method: "bank_transfer",
    amount: "546.00",
    allocations: [{ invoiceId: INVOICE, amount: "546.00" }],
  });
});

test("J2: a store_manager sees suppliers, receive goods and returns only", async ({ page, t }) => {
  await mockBackend(page, "store_manager");
  await page.goto("/purchasing");
  const tabs = page.getByRole("navigation", { name: t("purchasing.tabs.label") });
  await expect(tabs.getByRole("link")).toHaveText([
    t("purchasing.tab.suppliers"),
    t("purchasing.tab.receipts"),
    t("purchasing.tab.returns"),
  ]);
  await expect(page.getByText("Delta Foods")).toBeVisible();
  await expect(page.getByRole("button", { name: t("purchasing.suppliers.add") })).toHaveCount(0);
  await expectNoAxeViolations(page, "purchasing suppliers");
});
