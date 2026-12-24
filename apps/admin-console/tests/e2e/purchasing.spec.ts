import { expectNoAxeViolations } from "./axe";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1693 purchasing E2E against mocked Backend-Core, in both locales (RT-399).
 *
 * J1 (acceptance): a received receipt (recorded in VNext since RT-1750) → enter the supplier invoice
 *    for that receipt → pay it. A stateful
 *    mock plays the I-10a runtime: it computes the receipt's line costs and total, marks the receipt
 *    billed when the invoice names it, and moves the invoice's outstanding amount when it is paid.
 *    The Console computes none of that; every amount on screen is one the mock returned. Each write
 *    carries its own Idempotency-Key. Posting is `not_enabled`, so the cost notice shows.
 * J3 (RTV-42): a payment refused because ERPNext's balance is old says why, waits for the new reading
 * and is confirmed again by hand, using the supplier's credit.
 * J2: a store_manager (suppliers, receipts and returns only) is sent to VNext purchasing.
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

/** An invoice already in ERPNext, as the RTV-42 server sends it; each row adds its `balance`. */
const invoiceBase = {
  basis: "direct",
  supplierId: SUPPLIER,
  supplierName: supplier.name,
  invoiceDate: "2026-12-04",
  dueDate: "2027-01-03",
  recordedAt: "2026-12-04T09:00:00.000Z",
  currencyCode: "EGP",
  vatApplies: false,
  netAmount: "546.00",
  supplierTotal: "546.00",
  lines: [],
  paidAmount: "0.00",
  outstandingAmount: "546.00",
  payment: "unpaid",
  posting: { status: "posted" },
};

test("J1: a received receipt → enter the invoice → pay it", async ({ page, t, appLocale }) => {
  const b = await mockBackend(page);

  // 1. Goods were received in VNext (RT-1750 retired the classic receipts tab): seed that receipt.
  recordReceipt(b, {
    businessDate: "2026-12-04",
    supplierDeliveryNote: "DN-77",
    lines: [{ tenantProductRef: WATER, quantity: "12", stockingUnit: "carton", unitCost: "45.50" }],
  });
  await page.goto("/purchasing/invoices");
  await expect(page.locator("html")).toHaveAttribute("dir", appLocale === "ar" ? "rtl" : "ltr");

  // 2. Enter the supplier invoice for that receipt.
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

  // The wire: two writes, each with its own key; the invoice claims no VAT; the payment amount
  // is the sum of its allocations.
  expect(b.writes.map((w) => w.path.split("/").pop())).toEqual([
    "supplier-invoices",
    "supplier-payments",
  ]);
  expect(new Set(b.writes.map((w) => w.key)).size).toBe(2);
  expect(b.writes[0]?.body).toMatchObject({
    basis: "receipts",
    receiptIds: [RECEIPT],
    vatApplies: false,
    supplierTotal: "546.00",
  });
  expect(b.writes[1]?.body).toMatchObject({
    method: "bank_transfer",
    amount: "546.00",
    allocations: [{ invoiceId: INVOICE, amount: "546.00" }],
  });
});

test("J2: a store_manager has no classic purchasing tab and lands on VNext purchasing", async ({
  page,
}) => {
  await mockBackend(page, "store_manager");
  await page.goto("/purchasing");
  await expect(page).toHaveURL(/\/next\/stock\/purchasing$/);
});

test("J3: an old balance refuses the payment, then the new reading lets it through", async ({
  page,
  t,
}) => {
  const b = await mockBackend(page);
  const RETURN = "0190f5a2-3b4c-7d8e-9f01-0000000000a4";
  const old = "2026-12-04T09:00:00.000Z";
  const fresh = "2026-12-04T09:31:00.000Z";
  // The page opens on a usable reading; the server refuses the first payment and asks for another.
  let reading: Record<string, unknown> = {
    usable: true,
    readingAt: old,
    problem: null,
    requestedAt: null,
  };
  const credits = [{ returnId: RETURN, businessDate: "2026-12-02", availableAmount: "46.00" }];
  const row = (id: string, number: string, balance: Record<string, unknown>) => ({
    ...invoiceBase,
    invoiceId: id,
    supplierInvoiceNumber: number,
    balance: {
      creditAmount: "0.00",
      paidNotInErpnextAmount: "0.00",
      blockingReturns: [],
      ...balance,
    },
  });
  b.invoices.push(
    row(INVOICE, "INV-9", { state: "owed", owedAmount: "546.00", availableAmount: "546.00" }),
    row(RECEIPT, "INV-10", { state: "updating", owedAmount: null, availableAmount: null }),
  );
  await page.route("**/purchasing/supplier-balance-reading", (r) => r.fulfill(json(reading)));
  await page.route("**/purchasing/suppliers/*/balance", (r) =>
    r.fulfill(
      json({
        supplierId: SUPPLIER,
        currencyCode: "EGP",
        reading,
        erpnext: { balance: "700.00", otherItemsAmount: "154.00" },
        credits,
        beforeBooksStart: { owedAmount: "0.00", creditAmount: "0.00", notCalculatedCount: 0 },
      }),
    ),
  );
  const sent: { body: Record<string, unknown>; key?: string }[] = [];
  await page.route("**/purchasing/supplier-payments", (r) => {
    if (r.request().method() === "GET") return r.fulfill(json({ items: [] }));
    sent.push({ body: r.request().postDataJSON(), key: r.request().headers()["idempotency-key"] });
    if (sent.length > 1) return r.fulfill(json({}, 201));
    reading = { usable: false, readingAt: old, problem: "reading_in_progress", requestedAt: fresh };
    const details = { reason: "too_old", lastReadingAt: old, readingRequested: true };
    return r.fulfill(
      json({ error: { code: "balance_unavailable", message: "Refused", details } }, 422),
    );
  });

  await page.goto("/purchasing/payments");
  await page.getByRole("button", { name: t("purchasing.payments.add") }).click();
  const pay = page.getByRole("dialog", { name: t("purchasing.payments.addTitle") });
  await pay
    .getByRole("combobox", { name: t("purchasing.field.supplier"), exact: true })
    .selectOption(SUPPLIER);
  await pay.getByLabel(t("purchasing.payments.payNowOf", { number: "INV-9" })).fill("546.00");
  await expect(pay.getByText(t("purchasing.hold.updating"))).toBeVisible();
  const useCredit = t("purchasing.credits.useNowOf", { date: "2026-12-02", amount: "46.00 EGP" });
  await pay.getByLabel(useCredit).fill("46.00");
  await expectNoAxeViolations(page, "supplier payment with credit");

  const submit = pay.getByRole("button", { name: t("purchasing.payments.submit") });
  await submit.click();
  await expect(pay.getByText(t("purchasing.errors.balance_unavailable"))).toBeVisible();
  await expect(pay.getByText(t("purchasing.reading.notUsable"))).toBeVisible();
  await expectNoAxeViolations(page, "supplier payment refused for an old balance");

  reading = { usable: true, readingAt: fresh, problem: null, requestedAt: null };
  await expect(pay.getByText(t("purchasing.refusal.arrived"))).toBeVisible({ timeout: 10_000 });
  expect(sent).toHaveLength(1);
  await submit.click();
  await expect(pay).toHaveCount(0);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.body).toMatchObject({
    amount: "500.00",
    allocations: [{ invoiceId: INVOICE, amount: "546.00" }],
    credits: [{ returnId: RETURN, amount: "46.00" }],
  });
  expect(sent[1]?.key).not.toBe(sent[0]?.key);
});
