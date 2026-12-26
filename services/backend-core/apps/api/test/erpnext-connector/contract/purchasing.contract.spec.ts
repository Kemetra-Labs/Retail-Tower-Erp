/**
 * apps/api/test/erpnext-connector/contract/purchasing.contract.spec.ts
 *
 * RT-1690 (W10 I-10a) — structural and instance conformance of the purchasing
 * contracts (owner decision RT-1686, Mediate; plan Confluence 105381890):
 *
 *   * `packages/contracts/openapi/console-purchasing.openapi.yaml` (served by RT-1691 and RTV-42)
 *   * the RESERVED purchase kinds of
 *     `packages/contracts/openapi/erpnext-connector/posting-feed.yaml` 1.18.0-draft (RT-1692
 *     adopts the four kinds on PostingWorkItem in 1.19.0-draft)
 *     (loaded with an explicit `dir`: the production loader is non-recursive)
 *
 * It proves what a schema can carry: every console operation is served,
 * cookieAuth, non-disclosing and idempotent on writes; money and quantities are
 * exact-decimal strings; a client tenant, an ad-hoc product or a float is
 * refused; the reserved feed kinds are flat, strict and NOT on the feed
 * (`PostingWorkItem.kind` unchanged, no schema or operation references them).
 * Load-only: no app boot, no HTTP, no Docker. The runtime is RT-1691 (Backend-Core)
 * and RT-1692 (Connector).
 */
import "reflect-metadata";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { load as parseYaml } from "js-yaml";

import { loadOpenApiContracts } from "../../../src/openapi/loader";
import { CONTRACTS_DIR, yamlFiles } from "../../_helpers/openapi-routes";

type Node = Record<string, unknown>;

const CONSOLE_ID = "console-purchasing.openapi";
const FEED_ID = "posting-feed";

const READS = [
  "consoleListSuppliers",
  "consoleGetSupplier",
  "consoleListGoodsReceipts",
  "consoleGetGoodsReceipt",
  "consoleListSupplierInvoices",
  "consoleGetSupplierInvoice",
  "consoleListSupplierPayments",
  "consoleListSupplierReturns",
  "consoleGetSupplierBalance",
  "consoleGetSupplierBalanceReading",
  "consoleListPurchaseOrders",
  "consoleGetPurchaseOrder",
  "consoleGetPurchaseOrdersSetting",
] as const;
const WRITES = [
  "consoleCreateSupplier",
  "consoleUpdateSupplier",
  "consoleCreateGoodsReceipt",
  "consoleCreateSupplierInvoice",
  "consoleCreateSupplierPayment",
  "consoleCreateSupplierReturn",
  "consoleRequestSupplierReturn",
  "consoleRequestSupplierBalanceReading",
  "consoleCreatePurchaseOrder",
  "consoleCancelPurchaseOrder",
  "consoleClosePurchaseOrder",
  "consoleSetPurchaseOrdersSetting",
] as const;
/** RTV-42: asking ERPNext for a reading changes no business record, so it is the one write without an audit action. */
const NOT_AUDITED: ReadonlySet<string> = new Set(["consoleRequestSupplierBalanceReading"]);
/** RTV-59: a whole-value PUT, naturally idempotent, so it carries no key (as the count sessions switch). */
const NO_KEY: ReadonlySet<string> = new Set(["consoleSetPurchaseOrdersSetting"]);
const RESERVED = {
  purchase_receipt: "PurchaseReceiptWorkItem",
  purchase_invoice: "PurchaseInvoiceWorkItem",
  supplier_payment: "SupplierPaymentWorkItem",
  purchase_return: "PurchaseReturnWorkItem",
} as const;

const METHODS = ["get", "post", "put", "patch", "delete"] as const;

const SUPPLIER = "0190f5a4-1111-7aaa-8bbb-000000000001";
const PRODUCT = "0190f5a4-2222-7aaa-8bbb-000000000002";
const RECEIPT = "0190f5a4-3333-7aaa-8bbb-000000000003";
const LINE = "0190f5a4-4444-7aaa-8bbb-000000000004";
const INVOICE = "0190f5a4-5555-7aaa-8bbb-000000000005";
const STORE = "0190f5a4-6666-7aaa-8bbb-000000000006";
const WORK = "0190f5a4-7777-7aaa-8bbb-000000000007";

let consoleDoc: Node;
let feedDoc: Node;

function asNode(value: unknown): Node {
  return (value ?? {}) as Node;
}

function ops(doc: Node): Array<{ path: string; method: string; op: Node }> {
  return Object.entries(asNode(doc.paths)).flatMap(([path, item]) =>
    METHODS.flatMap((method) => {
      const op = asNode(item)[method];
      return op === undefined ? [] : [{ path, method, op: asNode(op) }];
    }),
  );
}

function deref(doc: Node, node: unknown): Node {
  const ref = asNode(node).$ref;
  if (typeof ref !== "string") return asNode(node);
  return ref
    .slice(2)
    .split("/")
    .reduce<Node>((acc, key) => asNode(acc[key]), doc);
}

beforeAll(() => {
  const top = loadOpenApiContracts().find((c) => c.id === CONSOLE_ID);
  const feed = loadOpenApiContracts({
    dir: resolve(CONTRACTS_DIR, "erpnext-connector"),
  }).find((c) => c.id === FEED_ID);
  if (!top || !feed) throw new Error("RT-1690 contracts not found by the production loader");
  consoleDoc = top.document as Node;
  feedDoc = feed.document as Node;
});

// ===========================================================================
// 1. Console contract: loadability, operations, security
// ===========================================================================
describe("RT-1690 console purchasing contract — operations and security", () => {
  it("is an OpenAPI 3.1 draft with exactly the planned operations, all served", () => {
    expect(consoleDoc.openapi).toBe("3.1.0");
    expect(asNode(consoleDoc.info).version).toBe("1.6.0-draft");
    const all = ops(consoleDoc);
    expect(all.map((o) => o.op.operationId).sort()).toEqual([...READS, ...WRITES].sort());
    for (const { op } of all) {
      expect(op["x-runtime-status"]).toBeUndefined();
      expect(op["x-runtime-note"]).toBeUndefined();
    }
  });

  it("introduces operationIds that no other contract uses", () => {
    const counts = new Map<string, number>();
    for (const file of yamlFiles(CONTRACTS_DIR)) {
      const doc = asNode(parseYaml(readFileSync(file, "utf8")));
      for (const { op } of ops(doc)) {
        const id = op.operationId;
        if (typeof id === "string") counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    for (const id of [...READS, ...WRITES]) expect([id, counts.get(id)]).toEqual([id, 1]);
  });

  it("every operation is cookieAuth only, with the non-disclosing 404 and the console 429", () => {
    for (const { op } of ops(consoleDoc)) {
      expect(op.security).toEqual([{ cookieAuth: [] }]);
      const responses = asNode(op.responses);
      expect(asNode(responses["404"]).$ref).toBe("#/components/responses/NotFound");
      expect(asNode(responses["429"]).$ref).toBe("#/components/responses/TooManyRequests");
    }
  });

  it("every write but a whole-value PUT requires Idempotency-Key, is audited and answers the RT-430 403", () => {
    for (const { op } of ops(consoleDoc)) {
      const id = op.operationId as string;
      if (!(WRITES as readonly string[]).includes(id)) continue;
      const keyed = !NO_KEY.has(id);
      expect([id, op["x-idempotency"]]).toEqual([id, keyed ? "required" : undefined]);
      if (NOT_AUDITED.has(id)) expect(op["x-audit-action"]).toBeUndefined();
      // RTV-46: the request belongs to inventory's list of approvals; the return it becomes is audited by purchasing.
      else if (id === "consoleRequestSupplierReturn") expect(op["x-audit-action"]).toBe("inventory.write_off_request.create");
      else expect(String(op["x-audit-action"])).toMatch(/^purchasing\./);
      const params = ((op.parameters as unknown[]) ?? []).map((p) => deref(consoleDoc, p));
      expect(params.some((p) => p.name === "Idempotency-Key" && p.in === "header" && p.required === true)).toBe(keyed);
      expect(asNode(asNode(op.responses)["403"]).$ref).toBe("#/components/responses/OriginRejected");
    }
  });

  it("every read has no request body and no Idempotency-Key", () => {
    for (const { method, op } of ops(consoleDoc)) {
      if (method !== "get") continue;
      expect(op.requestBody).toBeUndefined();
      const params = ((op.parameters as unknown[]) ?? []).map((p) => deref(consoleDoc, p));
      expect(params.some((p) => p.name === "Idempotency-Key")).toBe(false);
    }
  });
});

// ===========================================================================
// 2. Console instances (Ajv, JSON Schema 2020-12 = the OpenAPI 3.1 dialect)
// ===========================================================================
describe("RT-1690 console purchasing contract — instances", () => {
  let createSupplier: ValidateFunction;
  let updateSupplier: ValidateFunction;
  let createReceipt: ValidateFunction;
  let receipt: ValidateFunction;
  let createInvoice: ValidateFunction;
  let createPayment: ValidateFunction;
  let createReturn: ValidateFunction;
  let invoiceBalance: ValidateFunction;
  let supplierBalance: ValidateFunction;
  let balanceReading: ValidateFunction;
  let error: ValidateFunction;
  let createOrder: ValidateFunction;
  let order: ValidateFunction;
  let orderPage: ValidateFunction;
  let ordersSetting: ValidateFunction;
  let setOrders: ValidateFunction;
  let overOrder: ValidateFunction;

  beforeAll(() => {
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    addFormats(ajv);
    ajv.addSchema({ ...consoleDoc, $id: "console-purchasing" });
    const c = (schema: string): ValidateFunction =>
      ajv.compile({ $ref: `console-purchasing#/components/schemas/${schema}` });
    createSupplier = c("CreateSupplierRequest");
    updateSupplier = c("UpdateSupplierRequest");
    createReceipt = c("CreateGoodsReceiptRequest");
    receipt = c("GoodsReceipt");
    createInvoice = c("CreateSupplierInvoiceRequest");
    createPayment = c("CreateSupplierPaymentRequest");
    createReturn = c("CreateSupplierReturnRequest");
    invoiceBalance = c("InvoiceBalance");
    supplierBalance = c("SupplierBalance");
    balanceReading = c("BalanceReading");
    error = c("Error");
    createOrder = c("CreatePurchaseOrderRequest");
    order = c("PurchaseOrder");
    orderPage = c("PurchaseOrderPage");
    ordersSetting = c("PurchaseOrdersSetting");
    setOrders = c("SetPurchaseOrdersSettingRequest");
    overOrder = c("ReceiptOverOrderLine");
  });

  const line = { tenantProductRef: PRODUCT, quantity: "12", stockingUnit: "piece", unitCost: "8.75" };
  const receiptBody = { supplierId: SUPPLIER, businessDate: "2026-12-03", lines: [line] };

  it("accepts a supplier and refuses a tenant_id, an empty name and a bad tax number", () => {
    expect(createSupplier({ name: "Nile Foods", taxRegistrationNumber: "123456789" })).toBe(true);
    expect(createSupplier({ name: "Nile Foods", tenant_id: STORE })).toBe(false);
    expect(createSupplier({ name: "" })).toBe(false);
    expect(createSupplier({ name: "Nile Foods", taxRegistrationNumber: "12345" })).toBe(false);
  });

  it("a supplier edit needs the version and at least one change", () => {
    expect(updateSupplier({ version: 3, active: false })).toBe(true);
    expect(updateSupplier({ version: 3 })).toBe(false);
    expect(updateSupplier({ active: false })).toBe(false);
  });

  it("accepts a goods receipt and refuses a float, a negative or zero quantity, an ad-hoc line and a body storeId", () => {
    expect(createReceipt(receiptBody)).toBe(true);
    expect(createReceipt({ ...receiptBody, lines: [{ ...line, unitCost: 8.75 }] })).toBe(false);
    expect(createReceipt({ ...receiptBody, lines: [{ ...line, quantity: "-1" }] })).toBe(false);
    expect(createReceipt({ ...receiptBody, lines: [{ ...line, quantity: "0.000" }] })).toBe(false);
    const { tenantProductRef: _omit, ...adHoc } = line;
    expect(createReceipt({ ...receiptBody, lines: [{ ...adHoc, name: "loose item" }] })).toBe(false);
    expect(createReceipt({ ...receiptBody, storeId: STORE })).toBe(false);
    expect(createReceipt({ ...receiptBody, lines: [] })).toBe(false);
  });

  it("a stored receipt carries its posting state with a typed ERPNext document", () => {
    const stored = {
      receiptId: RECEIPT,
      storeId: STORE,
      supplierId: SUPPLIER,
      supplierName: "Nile Foods",
      businessDate: "2026-12-03",
      recordedAt: "2026-12-03T10:00:00Z",
      currencyCode: "EGP",
      lines: [
        {
          lineRef: LINE,
          tenantProductRef: PRODUCT,
          productName: "Tea 100g",
          quantity: "12",
          stockingUnit: "piece",
          unitCost: "8.75",
          lineCost: "105.00",
          returnedQuantity: "0",
        },
      ],
      totalCost: "105.00",
      billing: "unbilled",
      posting: { status: "posted", erpDocument: { doctype: "Purchase Receipt", name: "MAT-PRE-2026-00001" } },
    };
    expect(receipt(stored)).toBe(true);
    expect(receipt({ ...stored, posting: { status: "posted_ok" } })).toBe(false);
    // RTV-59: the same receipt recorded against an order; 2 of the 12 were extra.
    const counted = { ...stored.lines[0], orderLineRef: WORK, orderCountedQuantity: "10" };
    expect(receipt({ ...stored, purchaseOrderId: INVOICE, lines: [counted] })).toBe(true);
    expect(receipt({ ...stored, lines: [{ ...counted, orderCountedQuantity: "-1" }] })).toBe(false);
    expect(receipt({ ...stored, posting: { status: "posted", erpDocument: { doctype: "Journal Entry", name: "X" } } })).toBe(false);
  });

  it("accepts a receipts-based and a direct invoice, and refuses a mixed one", () => {
    const head = {
      supplierId: SUPPLIER,
      supplierInvoiceNumber: "INV-778",
      invoiceDate: "2026-12-04",
      dueDate: "2027-01-03",
      vatApplies: true,
      supplierTotal: "119.70",
    };
    expect(createInvoice({ ...head, basis: "receipts", receiptIds: [RECEIPT] })).toBe(true);
    expect(createInvoice({ ...head, basis: "direct", storeId: STORE, lines: [line] })).toBe(true);
    expect(createInvoice({ ...head, basis: "receipts", receiptIds: [RECEIPT], lines: [line] })).toBe(false);
    expect(createInvoice({ ...head, basis: "direct", lines: [line] })).toBe(false);
    expect(createInvoice({ ...head, basis: "credit", receiptIds: [RECEIPT] })).toBe(false);
    expect(createInvoice({ ...head, basis: "receipts", receiptIds: [RECEIPT, RECEIPT] })).toBe(false);
    expect(createInvoice({ ...head, basis: "receipts", receiptIds: [RECEIPT], supplierTotal: 119.7 })).toBe(false);
  });

  it("a payment is allocated to invoices; an advance or an unknown method is refused", () => {
    const pay = {
      supplierId: SUPPLIER,
      businessDate: "2026-12-05",
      method: "bank_transfer",
      amount: "119.70",
      allocations: [{ invoiceId: INVOICE, amount: "119.70" }],
    };
    expect(createPayment(pay)).toBe(true);
    expect(createPayment({ ...pay, method: "cash", storeId: STORE })).toBe(true);
    expect(createPayment({ ...pay, allocations: [] })).toBe(false);
    expect(createPayment({ ...pay, method: "cheque" })).toBe(false);
    expect(createPayment({ ...pay, amount: "0" })).toBe(false);
  });

  it("RTV-59: accepts an order and refuses an empty one, a zero quantity, a typed status and a body storeId", () => {
    const body = { supplierId: SUPPLIER, orderDate: "2026-12-23", lines: [line] };
    expect(createOrder(body)).toBe(true);
    expect(createOrder({ ...body, expectedDate: "2026-12-27" })).toBe(true);
    expect(createOrder({ ...body, note: "Call first" })).toBe(false);
    expect(createOrder({ ...body, lines: [] })).toBe(false);
    expect(createOrder({ ...body, lines: [{ ...line, quantity: "0" }] })).toBe(false);
    expect(createOrder({ ...body, status: "received" })).toBe(false);
    expect(createOrder({ ...body, storeId: STORE })).toBe(false);
    expect(setOrders({ enabled: true })).toBe(true);
    expect(setOrders({})).toBe(false);
    // A store manager reads on or off only.
    expect(ordersSetting({ enabled: true, changedAt: null, changedBy: null })).toBe(true);
    expect(ordersSetting({ enabled: true })).toBe(false);
  });

  it("RTV-59: an order read shows what came, what is on the way and that it is not in ERPNext", () => {
    const read = {
      orderId: WORK,
      storeId: STORE,
      supplierId: SUPPLIER,
      supplierName: "Nile Foods",
      orderDate: "2026-12-23",
      expectedDate: null,
      recordedAt: "2026-12-23T18:00:00Z",
      currencyCode: "EGP",
      status: "partly_received",
      lines: [
        {
          ...line,
          lineRef: INVOICE,
          productName: "Tea 250 g",
          lineCost: "105",
          receivedQuantity: "5",
          onTheWayQuantity: "7",
        },
      ],
      totalCost: "105",
      endedAt: null,
      erpPosting: "not_sent",
    };
    expect(order(read)).toBe(true);
    expect(order({ ...read, status: "draft" })).toBe(false);
    expect(order({ ...read, erpPosting: "posted" })).toBe(false);
    const { erpPosting: _e, ...silent } = read;
    expect(order(silent)).toBe(false);
    expect(orderPage({ items: [read], nextPageToken: "next" })).toBe(true);
    expect(orderPage({ items: [silent] })).toBe(false);
  });

  it("RTV-59: a receipt may name an order and its lines; a direct invoice line may not", () => {
    const ordered = { ...line, orderLineRef: WORK, acceptedExtraQuantity: "2" };
    expect(createReceipt({ ...receiptBody, purchaseOrderId: INVOICE, lines: [ordered, { ...line, tenantProductRef: WORK }] })).toBe(true);
    expect(createReceipt({ ...receiptBody, lines: [{ ...ordered, acceptedExtraQuantity: "0" }] })).toBe(false);
    const schemas = asNode(asNode(consoleDoc.components).schemas);
    const direct = asNode(asNode(schemas.CreateGoodsReceiptLine).properties);
    expect(Object.keys(direct).sort()).toEqual(["quantity", "stockingUnit", "tenantProductRef", "unitCost"]);
  });

  it("RTV-59: receipt_exceeds_order says what is left and what is extra on each line", () => {
    const over = { orderLineRef: WORK, leftQuantity: "0", extraQuantity: "3" };
    expect(overOrder(over)).toBe(true);
    expect(overOrder({ ...over, extraQuantity: "0" })).toBe(false);
    const answer = (code: string, details?: unknown) => error({ error: { code, message: "m", details } });
    expect(answer("receipt_exceeds_order", [over])).toBe(true);
    expect(answer("receipt_exceeds_order", [{}])).toBe(false);
    expect(error({ error: { code: "receipt_exceeds_order", message: "m" } })).toBe(false);
    expect(answer("validation_error", [{ path: ["lines"] }])).toBe(true);
    const refusal = { code: "receipt_exceeds_order", message: "More than was ordered.", request_id: WORK, details: [over] };
    expect(error({ error: refusal })).toBe(true);
  });

  it("RTV-42: a payment may use supplier credit, never an empty, negative or invoice-less one", () => {
    const pay = {
      supplierId: SUPPLIER,
      businessDate: "2026-12-23",
      method: "bank_transfer",
      amount: "99.75",
      allocations: [{ invoiceId: INVOICE, amount: "119.70" }],
      credits: [{ returnId: WORK, amount: "19.95" }],
    };
    expect(createPayment(pay)).toBe(true);
    expect(createPayment({ ...pay, credits: [] })).toBe(false);
    expect(createPayment({ ...pay, credits: null })).toBe(false);
    expect(createPayment({ ...pay, credits: [{ returnId: WORK, amount: "-19.95" }] })).toBe(false);
    expect(createPayment({ ...pay, amount: "0" })).toBe(false);
    expect(createPayment({ ...pay, allocations: [] })).toBe(false);
  });

  it("RTV-42: an invoice balance is known and never negative, or null", () => {
    const owed = { state: "owed", owedAmount: "99.75", availableAmount: "49.75", creditAmount: "0", paidNotInErpnextAmount: "0", blockingReturns: [] };
    const blocking = { returnId: WORK, storeId: STORE, businessDate: "2026-12-22", postingStatus: "pending" };
    expect(invoiceBalance(owed)).toBe(true);
    expect(invoiceBalance({ ...owed, state: "updating", owedAmount: null, availableAmount: null })).toBe(true);
    expect(invoiceBalance({ ...owed, availableAmount: "0", blockingReturns: [blocking] })).toBe(true);
    expect(invoiceBalance({ ...owed, owedAmount: "-1" })).toBe(false);
    expect(invoiceBalance({ ...owed, state: "paid" })).toBe(false);
    // A payment ERPNext refused must stay visible on the invoice, or the supplier is paid twice.
    const { paidNotInErpnextAmount: _p, ...silent } = owed;
    expect(invoiceBalance(silent)).toBe(false);
  });

  it("RTV-42: a supplier balance carries its reading, and is honest when there is none", () => {
    const reading = { usable: true, readingAt: "2026-12-23T18:00:00Z", problem: null, requestedAt: null };
    const balance = {
      supplierId: SUPPLIER,
      currencyCode: "EGP",
      reading,
      erpnext: { balance: "-20.05", otherItemsAmount: "50" },
      credits: [{ returnId: WORK, businessDate: "2026-12-20", availableAmount: "19.95" }],
      beforeBooksStart: { owedAmount: "0", creditAmount: "0", notCalculatedCount: 0 },
    };
    expect(supplierBalance(balance)).toBe(true);
    const never = { usable: false, readingAt: null, problem: "never_read", requestedAt: null };
    expect(balanceReading(never)).toBe(true);
    expect(supplierBalance({ ...balance, reading: never, erpnext: null, credits: [] })).toBe(true);
    expect(balanceReading({ ...never, problem: "unknown" })).toBe(false);
  });

  it("RTV-42: a refused payment says why, when the last reading was, and what blocks it", () => {
    const refusal = (code: string, details?: unknown): unknown => ({ error: { code, message: "m", ...(details === undefined ? {} : { details }) } });
    for (const reason of ["never_read", "too_old", "reading_in_progress", "connector_offline", "result_too_large", "read_failed"]) {
      expect(error(refusal("balance_unavailable", { reason, lastReadingAt: null, readingRequested: true }))).toBe(true);
    }
    expect(error(refusal("invoice_blocked_by_return", { invoiceIds: [INVOICE], returns: [{ returnId: WORK, storeId: STORE, businessDate: "2026-12-22", postingStatus: "rejected" }] }))).toBe(true);
    expect(error(refusal("validation_error", [{ path: ["amount"], message: "Invalid" }]))).toBe(true); // the shared filter's issue list
    expect(error(refusal("over_allocated"))).toBe(true);
    expect(error(refusal("balance_unavailable", { reason: "offline" }))).toBe(false);
    expect(error(refusal("balance_unavailable", { tenantId: STORE }))).toBe(false);
  });

  it("a return names receipt lines with a positive quantity and a closed reason", () => {
    const ret = {
      receiptId: RECEIPT,
      businessDate: "2026-12-06",
      reason: "damaged",
      lines: [{ receiptLineRef: LINE, quantity: "2" }],
    };
    expect(createReturn(ret)).toBe(true);
    expect(createReturn({ ...ret, reason: "changed_mind" })).toBe(false);
    expect(createReturn({ ...ret, lines: [{ receiptLineRef: LINE, quantity: "-2" }] })).toBe(false);
    expect(createReturn({ ...ret, lines: [{ tenantProductRef: PRODUCT, quantity: "2" }] })).toBe(false);
  });

  it("no schema declares a number type for money or quantity", () => {
    const text = JSON.stringify(asNode(consoleDoc.components).schemas);
    for (const key of ["amount", "unitCost", "lineCost", "quantity", "supplierTotal", "netAmount"]) {
      expect(text).not.toMatch(new RegExp(`"${key}":\\{"type":"(number|integer)"`));
    }
  });
});

// ===========================================================================
// 3. Posting feed: the reserved purchase kinds
// ===========================================================================
describe("RT-1690 / RT-1692 posting feed — purchase kinds", () => {
  const schemas = (): Node => asNode(asNode(feedDoc.components).schemas);
  const BODY: Record<string, [string, string]> = {
    purchase_receipt: ["purchaseReceipt", "PurchaseReceiptPosting"],
    purchase_invoice: ["purchaseInvoice", "PurchaseInvoicePosting"],
    supplier_payment: ["supplierPayment", "SupplierPaymentPosting"],
    purchase_return: ["purchaseReturn", "PurchaseReturnPosting"],
  };

  it("RT-1692: the feed adopted the four kinds in 1.19.0-draft (version moved on in RT-1701 and RT-1703), PostingWorkItem adopts the four kinds, one optional body each", () => {
    expect(asNode(feedDoc.info).version).toBe("1.29.0-draft");
    const item = asNode(schemas().PostingWorkItem);
    const props = asNode(item.properties);
    for (const [k, [body, schema]] of Object.entries(BODY)) {
      expect(asNode(props.kind).enum).toContain(k);
      expect(asNode(props[body]).$ref).toBe(`#/components/schemas/${schema}`);
      expect(item.required).not.toContain(body);
    }
    const info = String(asNode(feedDoc.info).description).replace(/\s+/g, " ");
    expect(info).toContain("RT-1692 (1.19.0-draft;");
    expect(info).toContain("Backend-Core still MUST NOT emit them");
  });

  it("each reserved work item is flat and strict, with its kind const and no sale", () => {
    for (const [k, name] of Object.entries(RESERVED)) {
      const s = asNode(schemas()[name]);
      expect([name, s.additionalProperties]).toEqual([name, false]);
      expect(asNode(asNode(s.properties).kind).const).toBe(k);
      expect(asNode(s.properties).sale).toBeUndefined();
      expect(s.required).toEqual(expect.arrayContaining(["workItemRef", "kind", "sourceSystem", "externalId", "payloadHash", "businessDate", "itemCursor"]));
    }
  });

  it("only PostingWorkItem references a purchase body, and nothing references the flat work items", () => {
    const purchase = [
      ...Object.values(RESERVED),
      "PurchaseSupplier",
      "PurchaseQuantity",
      "PurchaseLine",
      "PurchaseReceiptPosting",
      "PurchaseInvoicePosting",
      "PurchaseInvoiceLine",
      "SupplierPaymentPosting",
      "SupplierPaymentAllocation",
      "SupplierPaymentCredit",
      "PurchaseReturnPosting",
      "PurchaseReturnLine",
    ];
    const paths = JSON.stringify(feedDoc.paths);
    const outside = Object.entries(schemas())
      .filter(([name]) => !purchase.includes(name) && name !== "PostingWorkItem")
      .map(([, s]) => JSON.stringify(s))
      .join("\n");
    const workItem = JSON.stringify(schemas().PostingWorkItem);
    for (const name of purchase) {
      expect([name, paths.includes(`/schemas/${name}"`)]).toEqual([name, false]);
      expect([name, outside.includes(`/schemas/${name}"`)]).toEqual([name, false]);
    }
    for (const name of Object.values(RESERVED)) expect([name, workItem.includes(`/schemas/${name}"`)]).toEqual([name, false]);
  });

  describe("instances", () => {
    let receiptItem: ValidateFunction;
    let invoiceItem: ValidateFunction;
    let paymentItem: ValidateFunction;
    let returnItem: ValidateFunction;
    let postingItem: ValidateFunction;

    beforeAll(() => {
      const ajv = new Ajv2020({ strict: false, allErrors: true });
      addFormats(ajv);
      ajv.addSchema({ ...feedDoc, $id: "posting-feed" });
      const c = (schema: string): ValidateFunction => ajv.compile({ $ref: `posting-feed#/components/schemas/${schema}` });
      receiptItem = c(RESERVED.purchase_receipt);
      invoiceItem = c(RESERVED.purchase_invoice);
      paymentItem = c(RESERVED.supplier_payment);
      returnItem = c(RESERVED.purchase_return);
      postingItem = c("PostingWorkItem");
    });

    const supplier = { supplierRef: SUPPLIER, name: "Nile Foods", taxRegistrationNumber: "123456789" };
    const item = { doctype: "Item", name: "TEA-100" };
    const warehouse = { doctype: "Warehouse", name: "Store 1 - RT" };
    const base = (kind: string, externalId: string) => ({
      workItemRef: WORK,
      kind,
      sourceSystem: "retail-tower",
      externalId,
      payloadHash: "a".repeat(64),
      businessDate: "2026-12-03",
      itemCursor: "c-1",
    });

    // RT-1692: the same item is a valid PostingWorkItem; with a foreign body, the wrong provenance prefix, or as
    // another kind, it is refused.
    const expectAdopted = (ok: Record<string, unknown>): void => {
      expect(postingItem(ok)).toBe(true);
      expect(postingItem({ ...ok, externalId: `sale:${RECEIPT}` })).toBe(false);
      expect(postingItem({ ...ok, sale: {} })).toBe(false);
      expect(postingItem({ ...ok, kind: "sale_post" })).toBe(false);
      expect(postingItem({ ...ok, count: {} })).toBe(false);
    };

    it("validates a purchase receipt and refuses a float cost or a sale body", () => {
      const ok = {
        ...base("purchase_receipt", `goods_receipt:${RECEIPT}`),
        purchaseReceipt: {
          receiptRef: RECEIPT,
          storeId: STORE,
          supplier,
          recordedAt: "2026-12-03T10:00:00Z",
          currencyCode: "EGP",
          warehouseRef: warehouse,
          lines: [{ lineRef: LINE, erpnextItemRef: item, quantity: "12", unit: "Nos", unitCost: "8.75" }],
        },
      };
      expect(receiptItem(ok)).toBe(true);
      expectAdopted(ok);
      const floatCost = structuredClone(ok);
      (floatCost.purchaseReceipt.lines[0] as Record<string, unknown>).unitCost = 8.75;
      expect(receiptItem(floatCost)).toBe(false);
      expect(receiptItem({ ...ok, sale: {} })).toBe(false);
      expect(receiptItem({ ...ok, kind: "sale_post" })).toBe(false);
    });

    it("validates a receipts-based purchase invoice with input VAT", () => {
      const ok = {
        ...base("purchase_invoice", `supplier_invoice:${INVOICE}`),
        purchaseInvoice: {
          invoiceRef: INVOICE,
          basis: "receipts",
          supplier,
          supplierInvoiceNumber: "INV-778",
          dueDate: "2027-01-03",
          recordedAt: "2026-12-04T09:00:00Z",
          currencyCode: "EGP",
          vatApplies: true,
          supplierTotal: "119.70",
          againstReceipts: [`goods_receipt:${RECEIPT}`],
          lines: [{ lineRef: LINE, receiptLineRef: LINE, erpnextItemRef: item, quantity: "12", unit: "Nos", unitCost: "8.75" }],
        },
      };
      expect(invoiceItem(ok)).toBe(true);
      expectAdopted(ok);
      expect(invoiceItem({ ...ok, purchaseInvoice: { ...ok.purchaseInvoice, basis: "credit" } })).toBe(false);
      expect(invoiceItem({ ...ok, purchaseInvoice: { ...ok.purchaseInvoice, vatAmount: "14.70" } })).toBe(false);
    });

    it("validates a supplier payment and refuses one without allocations", () => {
      const ok = {
        ...base("supplier_payment", `supplier_payment:${WORK}`),
        supplierPayment: {
          paymentRef: WORK,
          supplier,
          method: "bank_transfer",
          recordedAt: "2026-12-05T09:00:00Z",
          currencyCode: "EGP",
          amount: "119.70",
          allocations: [{ invoiceExternalId: `supplier_invoice:${INVOICE}`, amount: "119.70" }],
        },
      };
      expect(paymentItem(ok)).toBe(true);
      expectAdopted(ok);
      expect(paymentItem({ ...ok, supplierPayment: { ...ok.supplierPayment, allocations: [] } })).toBe(false);

      // RTV-42 (1.22.0-draft): credits are optional, and left out rather than empty or null.
      const withCredits = (credits: unknown) => ({ ...ok, supplierPayment: { ...ok.supplierPayment, amount: "99.75", credits } });
      const credit = { returnExternalId: `supplier_return:${WORK}`, amount: "19.95" };
      expect(paymentItem(withCredits([credit]))).toBe(true);
      expect(postingItem(withCredits([credit]))).toBe(true);
      expect(paymentItem(withCredits([]))).toBe(false);
      expect(paymentItem(withCredits(null))).toBe(false);
      expect(paymentItem(withCredits([{ ...credit, amount: "-19.95" }]))).toBe(false);
      expect(paymentItem(withCredits([{ ...credit, invoiceExternalId: "x" }]))).toBe(false);
    });

    it("validates a purchase return against a receipt", () => {
      const ok = {
        ...base("purchase_return", `supplier_return:${WORK}`),
        purchaseReturn: {
          returnRef: WORK,
          storeId: STORE,
          supplier,
          recordedAt: "2026-12-06T09:00:00Z",
          reason: "damaged",
          receiptExternalId: `goods_receipt:${RECEIPT}`,
          invoiceExternalId: `supplier_invoice:${INVOICE}`,
          warehouseRef: warehouse,
          lines: [{ lineRef: LINE, receiptLineRef: LINE, erpnextItemRef: item, quantity: "2", unit: "Nos" }],
        },
      };
      expect(returnItem(ok)).toBe(true);
      expectAdopted(ok);
      const { receiptExternalId: _r, ...noReceipt } = ok.purchaseReturn;
      expect(returnItem({ ...ok, purchaseReturn: noReceipt })).toBe(false);
    });
  });
});
