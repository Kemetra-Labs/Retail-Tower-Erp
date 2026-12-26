/**
 * RTV-127: a tenant with open receipts and unpaid supplier invoices from before its books start date opens its books,
 * against real Postgres (every migration, the NOBYPASSRLS `app_test` pool). Each test has its own tenant.
 *
 *   - the list: what is left of each older invoice, and the value received and not billed;
 *   - the submit: refused when the file does not match the list, naming the invoices; accepted when it does;
 *   - after it: nothing older can be recorded, except the invoice of an older receipt, which posts without naming it;
 *   - nothing to open;
 *   - a document recorded at the same moment as the opening.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { HttpException } from "@nestjs/common";
import { Pool } from "pg";

import type { SubmitBooksCutoverBody } from "../../src/books-cutover/books-cutover.query";
import type { OpeningPreconditionDetails } from "../../src/books-cutover/books-opening.conditions";
import { BooksCutoverRefusedError, BooksCutoverService } from "../../src/books-cutover/books-cutover.service";
import { OpeningBatchInvalidError } from "../../src/books-cutover/books-cutover.rules";
import type { MembershipRepository } from "../../src/context";
import { ErpnextPostingService } from "../../src/erp-sync/erpnext-posting/erpnext-posting.service";
import { ErpnextSupplierBalanceService } from "../../src/erp-sync/erpnext-supplier-balance/erpnext-supplier-balance.service";
import { purchaseFeedAdapter } from "../../src/purchasing/purchase-posting.resend";
import { SupplierBalanceService } from "../../src/purchasing/supplier-balance.service";
import { PurchasingService, type PurchasingCaller } from "../../src/purchasing/purchasing.service";
import { SupplierInvoiceService, type CreateInvoiceInput } from "../../src/purchasing/supplier-invoices.service";
import { SupplierPaymentService } from "../../src/purchasing/supplier-payments.service";
import { olderReturnRoute, setNoWriteOffLimit } from "../purchasing/__older-return-route";
import { startPgEnvOrSkip } from "../_helpers/device-module-app";
import { workItemValidator } from "../_helpers/posting-feed-validator";
import { stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import { connector, openingBatch, seedOpeningTenant, seedRow, START, type OpeningTenant } from "./__support__/opening-tenant";
import { erpReader } from "./__support__/ready-tenant";

const OLD = "2026-04-10";
const OLDER = "2026-04-05";
const AFTER = "2026-05-02";

let env: PgTestEnv | null = null;
let admin: Pool;
let t: OpeningTenant;
let seq = 0;
const skipped = (): boolean => env === null;

beforeAll(async () => {
  env = await startPgEnvOrSkip("RTV-127 older purchases");
  if (env !== null) admin = new Pool({ connectionString: env.adminUri });
}, 180_000);
afterAll(async () => {
  await admin?.end();
  if (env) await stopPgEnv(env);
});
beforeEach(async () => {
  if (skipped()) return;
  t = await seedOpeningTenant(admin);
  await setNoWriteOffLimit(admin, t.tenantId, t.actorId);
});

const memberships = { findRoleCodeForUserInTenant: async () => "owner" } as unknown as MembershipRepository;
const caller = (): PurchasingCaller => ({
  tenantId: t.tenantId,
  userId: t.actorId,
  context: { userId: t.actorId, tenantId: t.tenantId, storeId: null, isPlatformAdmin: false, source: "session", storeAccess: { kind: "all" } },
  requestId: null,
});
const purchasing = () => new PurchasingService(env!.app, memberships);
const invoices = () => new SupplierInvoiceService(env!.app, memberships);
const payments = () => new SupplierPaymentService(env!.app, memberships);
const returns = () => olderReturnRoute(env!.app, memberships);
const books = () => new BooksCutoverService(env!.app, erpReader());

/** Receives `quantity` of the second product at 5.25. */
async function receive(day: string, quantity = "2"): Promise<{ receiptId: string; lineRef: string }> {
  const r = await purchasing().createReceipt(caller(), t.storeId, {
    supplierId: t.supplierId,
    businessDate: day,
    lines: [{ tenantProductRef: t.products[1], quantity, stockingUnit: "each", unitCost: "5.25" }],
  });
  return { receiptId: r["receiptId"] as string, lineRef: (r["lines"] as Record<string, string>[])[0]!["lineRef"]! };
}
const bill = (day: string, receiptIds: string[], total: string): Promise<Record<string, unknown>> =>
  invoices().createInvoice(caller(), {
    basis: "receipts",
    supplierId: t.supplierId,
    supplierInvoiceNumber: `INV-${++seq}`,
    invoiceDate: day,
    dueDate: day,
    vatApplies: false,
    supplierTotal: total,
    receiptIds,
  } as CreateInvoiceInput);
const direct = (day: string): Promise<Record<string, unknown>> =>
  invoices().createInvoice(caller(), {
    basis: "direct",
    supplierId: t.supplierId,
    supplierInvoiceNumber: `DIR-${++seq}`,
    invoiceDate: day,
    dueDate: day,
    vatApplies: false,
    supplierTotal: "5.25",
    storeId: t.storeId,
    lines: [{ tenantProductRef: t.products[1], quantity: "1", stockingUnit: "each", unitCost: "5.25" }],
  });
const pay = (day: string, invoiceId: unknown, amount: string) =>
  payments().createPayment(caller(), {
    supplierId: t.supplierId,
    businessDate: day,
    method: "bank_transfer",
    amount,
    allocations: [{ invoiceId: invoiceId as string, amount }],
  });
const giveBack = (day: string, receipt: { receiptId: string; lineRef: string }, quantity = "1") =>
  returns().createReturn(caller(), t.storeId, {
    receiptId: receipt.receiptId,
    businessDate: day,
    reason: "damaged",
    lines: [{ receiptLineRef: receipt.lineRef, quantity }],
  });

/**
 * One older invoice of 10.50 with 3.00 paid (7.50 left), one paid off, one older receipt of 3 x 5.25 not billed with one
 * returned (10.50), and one receipt from after the start, which is not the opening's business.
 */
async function olderBooks() {
  const billed = await receive(OLDER);
  const open = await bill(OLD, [billed.receiptId], "10.50");
  await pay(OLD, open["invoiceId"], "3.00");
  const settled = await bill(OLD, [(await receive(OLDER)).receiptId], "10.50");
  await pay(OLD, settled["invoiceId"], "10.50");
  const unbilled = await receive(OLD, "3");
  await giveBack(OLD, unbilled);
  await receive(AFTER);
  return { open: open["invoiceId"] as string, settled: settled["invoiceId"] as string, unbilled };
}

/** The opening that carries `olderBooks`: the stock of `openingBatch`, the open invoice and the unbilled receipt. */
function carrying(invoiceId: string, over: Partial<SubmitBooksCutoverBody> = {}): SubmitBooksCutoverBody {
  return openingBatch(t, {
    payables: [
      {
        partyId: t.supplierId,
        legacyInvoiceNumber: "INV-OLD",
        postingDate: OLD,
        dueDate: OLD,
        outstandingAmount: "7.5",
        purchaseInvoiceId: invoiceId,
      },
    ],
    receivedNotBilled: "10.5",
    // 10 of stock at 1, less 7.50 owed and 10.50 received and not billed.
    journalLines: [{ accountRef: "Capital Stock - T", debit: "8", credit: "0" }],
    ...over,
  });
}

const submit = (body: SubmitBooksCutoverBody) =>
  books().submit({ tenantId: t.tenantId, actorUserId: t.actorId, requestId: null, body });

async function refused(work: Promise<unknown>): Promise<OpeningPreconditionDetails> {
  const err: unknown = await work.then(() => null, (e: unknown) => e);
  if (!(err instanceof BooksCutoverRefusedError)) throw err ?? new Error("expected a refusal");
  expect([err.code, err.status]).toEqual(["opening_preconditions_unmet", 409]);
  return err.details as OpeningPreconditionDetails;
}

async function codeOf(work: Promise<unknown>): Promise<[number, string | undefined]> {
  const err: unknown = await work.then(() => null, (e: unknown) => e);
  if (!(err instanceof HttpException)) throw err ?? new Error("expected a refusal");
  return [err.getStatus(), (err.getResponse() as { code?: string }).code];
}

/** Ask for a supplier balance reading and let ERPNext answer with these open documents. */
async function readBalances(open: Readonly<Record<string, string>>): Promise<void> {
  const readings = new ErpnextSupplierBalanceService(env!.app);
  await new SupplierBalanceService(env!.app, memberships).requestReading(caller());
  const [request] = await readings.pull(t.tenantId);
  const result = await readings.report(t.tenantId, request!.requestRef, {
    outcome: "completed",
    currencyCode: request!.currencyCode,
    readAt: new Date().toISOString(),
    openDocuments: Object.entries(open).map(([externalId, outstandingAmount]) => ({
      sourceSystem: "retail-tower",
      externalId,
      documentName: "PINV-1",
      outstandingAmount,
    })),
    cancelledDocuments: [],
    suppliers: [],
  });
  expect(result.view.applied).toBe(true);
}

const post = async (on: boolean): Promise<void> => {
  await admin.query(
    `INSERT INTO tenant_purchasing_settings (tenant_id, posting_enabled, posting_changed_at, posting_changed_by) VALUES ($1, $2, now(), $3)`,
    [t.tenantId, on, t.actorId],
  );
};

describe("the older purchases list", () => {
  it("says what is left of each older invoice and what was received and not billed", async () => {
    if (skipped()) return;
    const { open } = await olderBooks();
    expect(await books().olderPurchases(t.tenantId)).toMatchObject({
      startDate: START,
      invoices: [{ invoiceId: open, supplierId: t.supplierId, invoiceDate: OLD, dueDate: OLD, outstandingAmount: "7.50" }],
      receivedNotBilled: "10.50",
    });
  });

  it("is empty for a tenant without a start date, which opens as before and takes none of the new fields", async () => {
    if (skipped()) return;
    t = await seedOpeningTenant(admin, null);
    const old = await receive(OLD);
    await bill(OLD, [old.receiptId], "10.50");
    expect(await books().olderPurchases(t.tenantId)).toEqual({ startDate: null, invoices: [], receivedNotBilled: "0" });
    for (const over of [{ receivedNotBilled: "1" }, { nothingToOpen: true as const, stock: [], journalLines: [] }]) {
      await expect(submit(openingBatch(t, over))).rejects.toThrow(OpeningBatchInvalidError);
    }
    await submit(openingBatch(t, { cutoverDate: START }));
  });
});

describe("the opening of older purchases", () => {
  it("refuses a file that does not match, naming the invoices", async () => {
    if (skipped()) return;
    const { open, settled } = await olderBooks();
    const without = await refused(submit(openingBatch(t)));
    expect(without.unmet).toEqual(["older_purchases_differ"]);
    expect(without.receivedNotBilled).toBe("10.50");
    expect(without.olderInvoices).toEqual([
      { purchaseInvoiceId: open, supplierInvoiceNumber: expect.stringMatching(/^INV-/), problem: "missing", outstandingAmount: "7.50" },
    ]);

    const wrong = await refused(
      submit(
        carrying(open, {
          payables: [
            { partyId: t.supplierId, legacyInvoiceNumber: "A", postingDate: OLD, dueDate: OLD, outstandingAmount: "10.5", purchaseInvoiceId: open },
            { partyId: t.supplierId, legacyInvoiceNumber: "B", postingDate: OLD, dueDate: OLD, outstandingAmount: "1", purchaseInvoiceId: settled },
          ],
          journalLines: [{ accountRef: "Capital Stock - T", debit: "12", credit: "0" }],
        }),
      ),
    );
    expect(wrong.olderInvoices.map((i) => [i.purchaseInvoiceId, i.problem])).toEqual([
      [open, "different"],
      [settled, "not_open"],
    ]);
    expect(wrong.receivedNotBilled).toBeNull();

    const short = await refused(submit(carrying(open, { receivedNotBilled: "10", journalLines: [{ accountRef: "C - T", debit: "7.5", credit: "0" }] })));
    expect([short.olderInvoices, short.receivedNotBilled]).toEqual([[], "10.50"]);
    expect((await books().read(t.tenantId)).latestBatchId).toBeNull();
  });

  it("sends the debt with the invoice it is left of, and the received-not-billed figure; the balance follows the ledger", async () => {
    if (skipped()) return;
    const { open } = await olderBooks();
    await submit(carrying(open));
    const erp = connector(env!, t.tenantId);
    for (const item of await erp.openings()) await erp.post(item.workItemRef);
    const [ledger] = await erp.openings();
    expect(ledger!.openingLedger).toMatchObject({
      receivedNotBilled: "10.5",
      payables: [{ purchaseInvoiceRef: open, outstandingAmount: "7.5" }],
    });
    const validate = workItemValidator();
    expect(validate(ledger) ? [] : validate.errors).toEqual([]);

    expect((await invoices().getInvoice(caller(), open))["balance"]).toMatchObject({ state: "updating" });
    await erp.post(ledger!.workItemRef);
    // Posted: ERPNext holds the opening bill, so what is owed is what a reading of it says.
    await readBalances({ [`supplier_invoice:${open}`]: "7.50" });
    // With purchase posting off nothing paid here would reach ERPNext, so nothing can be paid.
    expect((await invoices().getInvoice(caller(), open))["outstandingAmount"]).toBe("0.000000");
    await post(true);
    const invoice = await invoices().getInvoice(caller(), open);
    expect(invoice["balance"]).toMatchObject({ state: "owed" });
    expect(invoice["outstandingAmount"]).toBe("7.500000");
    // What was paid before the books stays in the invoice's history.
    expect(invoice["paidAmount"]).toBe("3.000000");
    const paid = await pay(AFTER, open, "7.50");
    const feed = new ErpnextPostingService(env!.app, undefined, purchaseFeedAdapter);
    const { items } = (await feed.pullPostings({ tenantId: t.tenantId, since: null, limit: 500 })) as unknown as { items: Record<string, any>[] };
    const sent = items.find((i) => i["kind"] === "supplier_payment")!;
    expect(sent["supplierPayment"]["allocations"]).toEqual([expect.objectContaining({ invoiceExternalId: `supplier_invoice:${open}` })]);
    expect(paid["posting"]).toMatchObject({ status: "pending" });
    const validate2 = workItemValidator();
    expect(validate2(sent) ? [] : validate2.errors).toEqual([]);
  });

  it("is refused while a return of goods that already left still waits for approval", async () => {
    if (skipped()) return;
    const { open, unbilled } = await olderBooks();
    await admin.query(`DELETE FROM tenant_inventory_settings WHERE tenant_id = $1`, [t.tenantId]);
    const asked = await returns().create(caller(), t.storeId, {
      receiptId: unbilled.receiptId,
      businessDate: OLD,
      reason: "damaged",
      goodsLeft: true,
      lines: [{ receiptLineRef: unbilled.lineRef, quantity: "1" }],
    });
    expect(asked.state).toBe("pending");
    expect((await refused(submit(carrying(open)))).unmet).toEqual(["older_return_waiting_approval"]);
  });

  it("after it, refuses every older document, and takes the late invoice of an older receipt", async () => {
    if (skipped()) return;
    const { open, unbilled } = await olderBooks();
    await submit(carrying(open));
    const before: [number, string] = [422, "before_books_start"];
    expect(await codeOf(receive(OLD))).toEqual(before);
    expect(await codeOf(direct(OLD))).toEqual(before);
    expect(await codeOf(pay(OLD, open, "1.00"))).toEqual(before);
    expect(await codeOf(giveBack(OLD, unbilled))).toEqual(before);
    expect(await codeOf(giveBack(AFTER, unbilled))).toEqual([422, "return_of_older_goods"]);
    // With posting off a bill or a payment would never reach ERPNext, which holds the debt.
    expect(await codeOf(bill(OLD, [unbilled.receiptId], "10.50"))).toEqual([422, "posting_off"]);
    expect(await codeOf(pay(AFTER, open, "1.00"))).toEqual([422, "posting_off"]);
    // With it on, the supplier's own date stays, before the start or after it.
    await post(true);
    await bill(OLD, [unbilled.receiptId], "10.50");
  });

  it("before it, takes no bill or payment dated from the start on an older purchase while posting is off", async () => {
    if (skipped()) return;
    const { open, unbilled } = await olderBooks();
    expect(await codeOf(bill(AFTER, [unbilled.receiptId], "10.50"))).toEqual([422, "posting_off"]);
    expect(await codeOf(pay(AFTER, open, "1.00"))).toEqual([422, "posting_off"]);
  });

  it.each([false, true])(
    "counts a return made before an older bill once (posting %s)",
    async (on) => {
      if (skipped()) return;
      const receipt = await receive(OLDER, "3");
      await giveBack(OLD, receipt);
      if (on) await post(true);
      // The bill never posts (the opening is not sent yet), so it is in full and the return comes off once.
      const older = await bill(OLD, [receipt.receiptId], "15.75");
      expect(await books().olderPurchases(t.tenantId)).toMatchObject({
        invoices: [{ invoiceId: older["invoiceId"], outstandingAmount: "10.50" }],
        receivedNotBilled: "0",
      });
    },
  );

  it("with posting on, sends the late invoice without naming the older receipt, on the start day", async () => {
    if (skipped()) return;
    const { open, unbilled } = await olderBooks();
    await submit(carrying(open));
    await post(true);
    const late = await bill(OLD, [unbilled.receiptId], "10.50");
    const erp = connector(env!, t.tenantId);
    for (const item of await erp.openings()) await erp.post(item.workItemRef);
    const [ledger] = await erp.openings();
    await erp.post(ledger!.workItemRef);
    const feed = new ErpnextPostingService(env!.app, undefined, purchaseFeedAdapter);
    const { items } = (await feed.pullPostings({ tenantId: t.tenantId, since: null, limit: 500 })) as unknown as { items: Record<string, any>[] };
    const item = items.find((i) => i["kind"] === "purchase_invoice")!;
    expect(item["businessDate"]).toBe(START);
    expect(item["purchaseInvoice"]).toMatchObject({ supplierInvoiceDate: OLD });
    expect(item["purchaseInvoice"]["againstReceipts"] ?? []).toEqual([]);
    expect(item["purchaseInvoice"]["lines"].map((l: Record<string, unknown>) => l["receiptLineRef"] ?? null)).toEqual([null]);
    const validate = workItemValidator();
    expect(validate(item) ? [] : validate.errors).toEqual([]);
    expect((await invoices().getInvoice(caller(), late["invoiceId"] as string))["posting"]).toMatchObject({ status: "pending" });
  });

  it("bills an older receipt whose unit cost is finer than the feed carries, at the same amount", async () => {
    if (skipped()) return;
    const r = await purchasing().createReceipt(caller(), t.storeId, {
      supplierId: t.supplierId,
      businessDate: OLD,
      lines: [{ tenantProductRef: t.products[1], quantity: "1", stockingUnit: "each", unitCost: "1.123456" }],
    });
    await post(true);
    const late = await bill(AFTER, [r["receiptId"] as string], "1.12");
    expect(late["posting"]).toMatchObject({ status: "pending" });
    expect((late["lines"] as Record<string, string>[])[0]).toMatchObject({ unitCost: "1.123500", lineCost: "1.120000" });
  });

  it("refuses, while posting is on, a return dated before its receipt", async () => {
    if (skipped()) return;
    await post(true);
    const later = await receive("2026-05-04");
    await admin.query(`UPDATE erpnext_posting_status SET status = 'posted', document_ref = '{"doctype":"Purchase Receipt","name":"PR-1"}', posted_at = now() WHERE tenant_id = $1`, [t.tenantId]);
    expect(await codeOf(giveBack(AFTER, later))).toEqual([422, "return_before_document"]);
  });
});

describe("nothing to open", () => {
  const nothing = (over: Partial<SubmitBooksCutoverBody> = {}) =>
    openingBatch(t, { stock: [], journalLines: [], nothingToOpen: true, ...over });

  it("is done at once and releases what waited", async () => {
    if (skipped()) return;
    const waiting = await seedRow(admin, t, { kind: "sale", day: AFTER });
    const erp = connector(env!, t.tenantId);
    expect(await erp.page()).toEqual([]);
    const body = await submit(nothing());
    expect(body.status).toBe("posted");
    expect(body.wait).toMatchObject({ waiting: false });
    expect(await erp.openings()).toEqual([]);
    expect(await erp.page()).toEqual([waiting]);
  });

  it("is refused with stock on hand or an open older purchase, and in a file that has lines", async () => {
    if (skipped()) return;
    await receive(OLD);
    const details = await refused(submit(nothing()));
    expect(details.unmet).toEqual(["older_purchases_differ", "stock_on_hand"]);
    await expect(submit(openingBatch(t, { nothingToOpen: true }))).rejects.toThrow(OpeningBatchInvalidError);
  });
});

describe("a document recorded at the same moment as the opening", () => {
  /** Whichever goes first, the other is refused: the opening never carries a figure that the document changed. */
  async function race(open: string, record: () => Promise<unknown>): Promise<void> {
    const [opening, document] = await Promise.allSettled([submit(carrying(open)), record()]);
    expect([opening.status, document.status].sort()).toEqual(["fulfilled", "rejected"]);
    if (opening.status === "rejected") {
      expect((opening.reason as BooksCutoverRefusedError).details).toMatchObject({ unmet: ["older_purchases_differ"] });
    } else {
      expect(await codeOf(Promise.reject((document as PromiseRejectedResult).reason))).toEqual([422, "before_books_start"]);
    }
  }

  it("a payment", async () => {
    if (skipped()) return;
    const { open } = await olderBooks();
    await race(open, () => pay(OLD, open, "1.00"));
  });

  it("a receipt", async () => {
    if (skipped()) return;
    const { open } = await olderBooks();
    await race(open, () => receive(OLD));
  });

  it("a direct invoice", async () => {
    if (skipped()) return;
    const { open } = await olderBooks();
    await race(open, () => direct(OLD));
  });
});
