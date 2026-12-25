/**
 * RT-1702 — the pure rules of the books cutover: the balance, the 400 rules the schema cannot express, the store part
 * split, the deployment gate and the status derived from the posting rows. No database.
 */
import type { CutoverPartState, OpeningDocument, OpeningDocumentsReport, OpeningStockBody } from "../../src/erp-sync";
import { admittedTenants } from "../../src/books-cutover/books-cutover.gate";
import { SubmitBooksCutoverSchema, type SubmitBooksCutoverBody } from "../../src/books-cutover/books-cutover.query";
import {
  batchImbalance,
  checkBatchRules,
  latestToday,
  OpeningBatchInvalidError,
  PART_LINES,
  planStockParts,
} from "../../src/books-cutover/books-cutover.rules";
import { linesByErpItem, splitKeptLines } from "../../src/books-cutover/books-cutover.kept-parts";
import { judgeRecovery, MAX_LISTED } from "../../src/books-cutover/books-cutover.recovery";
import { batchView, failureCodeOf } from "../../src/books-cutover/books-cutover.status";

const T = "0a000000-0000-7000-8000-000017020001";
const S1 = "0a000000-0000-7000-8000-000017020011";
const S2 = "0a000000-0000-7000-8000-000017020012";
const P1 = "0a000000-0000-7000-8000-000017020021";
const C1 = "0a000000-0000-7000-8000-000017020031";
const NOW = new Date("2026-12-04T10:00:00Z");

function batch(over: Partial<SubmitBooksCutoverBody> = {}): SubmitBooksCutoverBody {
  return {
    expectedBatchId: null,
    cutoverDate: "2026-12-01",
    currencyCode: "EGP",
    // 3 x 10.5 = 31.5 of stock, 100 receivable, 50 payable, journal credit 81.5: balanced.
    stock: [{ storeId: S1, lines: [{ productId: P1, quantity: "3", unit: "piece", unitCost: "10.5", zeroCostConfirmed: false }] }],
    receivables: [{ partyId: C1, legacyInvoiceNumber: "INV-1", postingDate: "2026-11-01", dueDate: "2026-12-31", outstandingAmount: "100" }],
    payables: [{ partyId: C1, legacyInvoiceNumber: "BILL-1", postingDate: "2026-11-02", dueDate: "2026-12-31", outstandingAmount: "50" }],
    journalLines: [{ accountRef: "Capital Stock - T", debit: "0", credit: "81.5" }],
    accountant: { name: "A. Accountant", signedOn: "2026-12-02", fileSha256: "a".repeat(64) },
    ...over,
  };
}

const invalid = (body: SubmitBooksCutoverBody): string | null => {
  try {
    checkBatchRules(body, NOW);
    return null;
  } catch (err) {
    if (err instanceof OpeningBatchInvalidError) return err.message;
    throw err;
  }
};

describe("RT-1702 the batch balance", () => {
  it("is zero for a balanced batch, with each stock line's value rounded as ERPNext rounds it", () => {
    expect(batchImbalance(batch())).toBe(0n);
    const fine = batch({
      stock: [{ storeId: S1, lines: [{ productId: P1, quantity: "0.333333", unit: "kg", unitCost: "3", zeroCostConfirmed: false }] }],
      receivables: [],
      payables: [],
      journalLines: [{ accountRef: "Capital Stock - T", debit: "0", credit: "1" }],
    });
    // 0.999999 of stock is 1.00 in ERPNext.
    expect(batchImbalance(fine)).toBe(0n);
  });

  it.each([
    // Seen on ERPNext 16.51 (RTV-90): half goes to the even neighbour.
    ["0.335", "1", "0.34"],
    ["0.345", "1", "0.34"],
    ["1.255", "3.33", "4.18"],
    ["0.125", "10.1", "1.26"],
    ["0.005", "1", "0"],
    ["0.015", "1", "0.02"],
  ])("values %s at %s as %s, line by line", (quantity, unitCost, value) => {
    const line = { quantity, unit: "kg", unitCost, zeroCostConfirmed: false };
    const lines = [{ ...line, productId: P1 }, { ...line, productId: C1 }];
    const both = String((Number(value) * 2).toFixed(2));
    const weighed = batch({
      stock: [{ storeId: S1, lines }],
      receivables: [],
      payables: [],
      journalLines: [{ accountRef: "Capital Stock - T", debit: "0", credit: both }],
    });
    expect(batchImbalance(weighed)).toBe(0n);
  });

  it("is non-zero when one side is missing", () => {
    expect(batchImbalance(batch({ payables: [] }))).not.toBe(0n);
  });
});

describe("RT-1702 the 400 rules", () => {
  it("accepts a valid batch", () => {
    expect(invalid(batch())).toBeNull();
  });

  it("refuses a future cutover date, an empty batch and duplicates", () => {
    expect(invalid(batch({ cutoverDate: "2026-12-06" }))).toMatch(/future/);
    expect(invalid(batch({ stock: [], receivables: [], payables: [], journalLines: [] }))).toMatch(/nothing/);
    const line = batch().stock[0]!.lines[0]!;
    expect(invalid(batch({ stock: [batch().stock[0]!, batch().stock[0]!] }))).toMatch(/store appears twice/);
    expect(invalid(batch({ stock: [{ storeId: S1, lines: [line, line] }] }))).toMatch(/product appears twice/);
  });

  it("ties zeroCostConfirmed to a zero unit cost, both ways", () => {
    const line = batch().stock[0]!.lines[0]!;
    expect(invalid(batch({ stock: [{ storeId: S1, lines: [{ ...line, unitCost: "0.00" }] }] }))).toMatch(/zeroCostConfirmed/);
    expect(invalid(batch({ stock: [{ storeId: S1, lines: [{ ...line, zeroCostConfirmed: true }] }] }))).toMatch(/zeroCostConfirmed/);
  });

  it("refuses an invoice dated after the cutover and a journal line with both or neither side", () => {
    const r = batch().receivables[0]!;
    expect(invalid(batch({ receivables: [{ ...r, postingDate: "2026-12-02" }] }))).toMatch(/postingDate/);
    expect(invalid(batch({ receivables: [{ ...r, dueDate: r.postingDate }] }))).toBeNull();
    expect(invalid(batch({ payables: [{ ...batch().payables[0]!, dueDate: "2026-11-01" }] }))).toMatch(/dueDate is before/);
    expect(invalid(batch({ journalLines: [{ accountRef: "X", debit: "1", credit: "1" }] }))).toMatch(/exactly one/);
    expect(invalid(batch({ journalLines: [{ accountRef: "X", debit: "0", credit: "0.0" }] }))).toMatch(/exactly one/);
  });

  it("takes today as the latest calendar date on Earth", () => {
    expect(latestToday(new Date("2026-12-04T10:00:00Z"))).toBe("2026-12-05");
    expect(latestToday(new Date("2026-12-04T09:00:00Z"))).toBe("2026-12-04");
  });

  it("the schema refuses an unknown key, a missing unit and a malformed date", () => {
    expect(SubmitBooksCutoverSchema.safeParse(batch()).success).toBe(true);
    expect(SubmitBooksCutoverSchema.safeParse({ ...batch(), tenantId: T }).success).toBe(false);
    const { unit: _unit, ...noUnit } = batch().stock[0]!.lines[0]!;
    expect(SubmitBooksCutoverSchema.safeParse({ ...batch(), stock: [{ storeId: S1, lines: [noUnit] }] }).success).toBe(false);
    expect(SubmitBooksCutoverSchema.safeParse({ ...batch(), cutoverDate: "2026-02-30" }).success).toBe(false);
  });
});

describe("RT-1702 the store parts", () => {
  it("cuts each store into parts of 100 lines (ERPNext submits more in the background), in store order", () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => i);
    const parts = planStockParts([
      { storeId: S1, lines: lines(PART_LINES * 2 + 1) },
      { storeId: S2, lines: lines(3) },
    ]);
    expect(parts.map((p) => [p.storeId, p.lines.length])).toEqual([
      [S1, 100],
      [S1, 100],
      [S1, 1],
      [S2, 3],
    ]);
  });
});

describe("RTV-89 the most parts of a batch", () => {
  it("refuses stock that needs more than 2000 parts", () => {
    const line = batch().stock[0]!.lines[0]!;
    const stores = (n: number, lines: number) =>
      Array.from({ length: n }, (_, s) => ({
        storeId: `store-${s}`,
        lines: Array.from({ length: lines }, (_, l) => ({ ...line, productId: `product-${l}` })),
      }));
    const now = new Date("2026-12-04T10:00:00Z");
    expect(() => checkBatchRules({ ...batch(), stock: stores(20, 10_000) }, now)).not.toThrow();
    expect(() => checkBatchRules({ ...batch(), stock: [...stores(20, 10_000), { storeId: "one-more", lines: [line] }] }, now)).toThrow(
      "2001 parts",
    );
  });
});

describe("RTV-89 the most journal lines of a batch", () => {
  it("counts the balancing row ERPNext gets when the lines do not balance", () => {
    const now = new Date("2026-12-04T10:00:00Z");
    const lines = (n: number, side: (i: number) => { debit: string; credit: string }) =>
      Array.from({ length: n }, (_, i) => ({ accountRef: `Account ${i} - RT`, ...side(i) }));
    const debit = () => ({ debit: "1", credit: "0" });
    const both = (i: number) => (i % 2 === 0 ? debit() : { debit: "0", credit: "1" });
    expect(() => checkBatchRules({ ...batch(), journalLines: lines(99, debit) }, now)).not.toThrow();
    expect(() => checkBatchRules({ ...batch(), journalLines: lines(100, both) }, now)).not.toThrow();
    expect(() => checkBatchRules({ ...batch(), journalLines: lines(100, debit) }, now)).toThrow("101 rows");
  });
});

describe("RT-1702 the deployment gate", () => {
  it("admits only listed tenants, and nobody while the switch is off", () => {
    expect([...admittedTenants({ RT_BOOKS_CUTOVER_TENANT_ALLOWLIST: T })]).toEqual([]);
    expect([...admittedTenants({ RT_BOOKS_CUTOVER_ENABLED: "1", RT_BOOKS_CUTOVER_TENANT_ALLOWLIST: T })]).toEqual([]);
    expect([...admittedTenants({ RT_BOOKS_CUTOVER_ENABLED: "true" })]).toEqual([]);
    expect([
      ...admittedTenants({ RT_BOOKS_CUTOVER_ENABLED: "true", RT_BOOKS_CUTOVER_TENANT_ALLOWLIST: ` ${T.toUpperCase()} , *, not-a-uuid` }),
    ]).toEqual([T]);
  });
});

const part = (over: Partial<CutoverPartState>): CutoverPartState => ({
  id: "part",
  workItemRef: "row",
  externalId: "opening_stock:part",
  kind: "opening_stock",
  storeId: S1,
  status: "pending",
  rejectionCategory: null,
  rejectionMessage: null,
  documentToCheck: null,
  updatedAt: new Date("2026-12-24T10:00:00Z"),
  ...over,
});

describe("RT-1702 the status", () => {
  it("is submitted, then posting, then posted", () => {
    const ledger = part({ kind: "opening_ledger", storeId: null });
    expect(batchView([part({}), part({ storeId: S2 }), ledger]).status).toBe("submitted");
    const halfway = batchView([part({ status: "posted" }), part({ storeId: S2 }), ledger]);
    expect(halfway.status).toBe("posting");
    expect(halfway.stores.map((s) => s.status)).toEqual(["posted", "waiting"]);
    const done = batchView([part({ status: "posted" }), part({ storeId: S2, status: "posted" }), { ...ledger, status: "posted" }]);
    expect(done.status).toBe("posted");
  });

  it("is failed with the Connector's code", () => {
    const rejected = part({ status: "permanently_rejected", rejectionCategory: "validation", rejectionMessage: "uom_mismatch: unit" });
    const ledger = part({ kind: "opening_ledger", storeId: null });
    const failed = batchView([rejected, ledger]);
    expect([failed.status, failed.failureCode]).toEqual(["failed", "uom_mismatch"]);
    expect(failed.stores[0]).toEqual({ storeId: S1, status: "failed", failureCode: "uom_mismatch" });
    const ledgerFailed = batchView([
      part({ status: "posted" }),
      { ...ledger, status: "permanently_rejected", rejectionCategory: "validation", rejectionMessage: "temporary_opening_not_zero: 5" },
    ]);
    expect([ledgerFailed.status, ledgerFailed.failureCode]).toEqual(["failed", "temporary_opening_not_zero"]);
  });

  it("falls back to the rejection category when the message carries no code", () => {
    expect(failureCodeOf(part({ rejectionCategory: "retry_budget_exhausted", rejectionMessage: null }))).toBe("retry_budget_exhausted");
  });
});

describe("RTV-90 what a failed batch needs before it is replaced", () => {
  const CHANGED = new Date("2026-12-24T10:00:00Z");
  const stock = (n: number, status: string, over: Partial<CutoverPartState> = {}): CutoverPartState =>
    part({ id: `p${n}`, workItemRef: `w${n}`, externalId: `opening_stock:p${n}`, status, ...over });
  const ledger = (status: string): CutoverPartState =>
    part({ id: "l", workItemRef: "wl", externalId: "opening_ledger:b", kind: "opening_ledger", storeId: null, status });
  const doc = (externalId: string, state: OpeningDocument["state"] = "submitted"): OpeningDocument => ({
    externalId,
    doctype: externalId.startsWith("opening_stock") ? "Stock Reconciliation" : "Sales Invoice",
    name: `doc of ${externalId}`,
    state,
  });
  const look = (documents: OpeningDocument[], over: Partial<OpeningDocumentsReport> = {}): OpeningDocumentsReport => ({
    requestedAt: new Date(CHANGED.getTime() + 1),
    fresh: true,
    documents,
    ...over,
  });
  const REJECTED = "permanently_rejected";
  const failed = [stock(1, "posted"), stock(2, REJECTED), ledger("pending")];

  it("keeps the posted part ERPNext still holds; the ledger behind a failed part does not wait", () => {
    const { view, keptPartIds } = judgeRecovery(failed, look([doc("opening_stock:P1")]), true);
    expect(keptPartIds).toEqual(["p1"]);
    expect(view).toMatchObject({ blockedBy: null, keptPartCount: 1, gonePartCount: 0, documentCount: 0, failedPartCount: 1 });
    expect(view.failedParts).toEqual([{ workItemRef: "w2", kind: "opening_stock", storeId: S1, failureCode: null }]);
  });

  it("a posted part ERPNext no longer holds is gone, and does not block", () => {
    const { view, keptPartIds } = judgeRecovery(failed, look([]), true);
    expect([keptPartIds, view.blockedBy, view.gonePartCount]).toEqual([[], null, 1]);
  });

  it.each([
    ["no answer", null],
    ["an old answer", look([], { fresh: false })],
    ["an answer asked for at the moment of the last change", look([], { requestedAt: CHANGED })],
  ])("%s does not count", (_name, answer) => {
    const { view, keptPartIds } = judgeRecovery(failed, answer, true);
    expect([keptPartIds, view.blockedBy, view.lookedAt, view.gonePartCount]).toEqual([[], "look_needed", null, 0]);
  });

  it("a second Connector makes the answer doubtful, and a waiting part comes before both", () => {
    expect(judgeRecovery(failed, look([]), false).view.blockedBy).toBe("connector_not_single");
    for (const waiting of ["pending", "failed_transient"]) {
      const parts = [stock(1, waiting), stock(2, REJECTED), ledger("pending")];
      expect(judgeRecovery(parts, null, false).view.blockedBy).toBe("parts_waiting");
    }
  });

  it.each([
    ["a document of a failed part", doc("opening_stock:p2"), "w2"],
    ["a draft of a posted part", doc("opening_stock:p1", "draft"), "w1"],
    ["a document ERPNext is still working on", doc("opening_stock:p2", "in_progress"), "w2"],
    ["a row of the ledger", doc("opening_ledger:b#receivable:r"), "wl"],
    ["a leftover of an older batch", doc("opening_stock:old"), null],
  ])("%s must be settled first", (_name, found, workItemRef) => {
    const { view } = judgeRecovery(failed, look([found]), true);
    expect([view.blockedBy, view.documentCount]).toEqual(["documents_unsettled", 1]);
    expect(view.documents[0]).toMatchObject({ name: found.name, state: found.state, workItemRef });
  });

  it("lists the first documents and counts them all", () => {
    const many = Array.from({ length: MAX_LISTED + 5 }, (_, i) => doc(`opening_ledger:b#receivable:r${i}`));
    const { view } = judgeRecovery([stock(1, "posted"), ledger(REJECTED)], look([doc("opening_stock:p1"), ...many]), true);
    expect([view.documents.length, view.documentCount, view.keptPartCount]).toEqual([MAX_LISTED, MAX_LISTED + 5, 1]);
  });
});

describe("RTV-90 the lines ERPNext already holds", () => {
  const refs = { items: new Map([[P1, "ITEM-1"], [C1, "ITEM-2"]]), warehouses: new Map([[S1, "W1"], [S2, "W2"]]) };
  const line = (productId: string, over = {}) => ({ productId, quantity: "40", unit: "kg", unitCost: "2.50", zeroCostConfirmed: false, ...over });
  const kept = (over: Partial<OpeningStockBody> = {}): OpeningStockBody => ({
    batchRef: "b",
    partRef: "p",
    partIndex: 1,
    partCount: 1,
    storeId: S1,
    warehouseRef: "W1",
    currencyCode: "EGP",
    lines: [{ lineRef: "l", erpnextItemRef: "ITEM-1", quantity: "40.0", unit: "kg", valuationRate: "2.5" }],
    ...over,
  });
  const split = (stock: SubmitBooksCutoverBody["stock"], parts = [kept()]) => splitKeptLines(stock, linesByErpItem(stock, refs)!, parts);

  it("finds them by value, and leaves the rest, without a store that has nothing left", () => {
    const stock = [
      { storeId: S1, lines: [line(P1)] },
      { storeId: S2, lines: [line(P1), line(C1)] },
    ];
    expect(split(stock)).toEqual({ rest: [stock[1]], changed: [] });
  });

  it.each([{ quantity: "41" }, { unitCost: "2.51" }, { unit: "piece" }])("names a line that changed: %o", (over) => {
    const { changed } = split([{ storeId: S1, lines: [line(P1, over)] }]);
    expect(changed).toMatchObject([{ storeId: S1, warehouseRef: "W1", erpnextItemRef: "ITEM-1", posted: { quantity: "40.0" }, sent: over }]);
  });

  it("names a line that is missing, or whose product or store now leads elsewhere", () => {
    expect(split([{ storeId: S1, lines: [line(C1)] }]).changed).toMatchObject([{ sent: null }]);
    expect(split([{ storeId: S1, lines: [line(P1)] }], [kept({ warehouseRef: "W-old" })]).changed).toMatchObject([{ sent: null }]);
    expect(split([{ storeId: S1, lines: [line(P1)] }], [kept({ storeId: S2 })]).changed).toMatchObject([{ sent: null }]);
  });

  it("refuses two lines that lead to one ERPNext Item in one warehouse", () => {
    const one = { items: new Map([[P1, "ITEM-1"], [C1, "ITEM-1"]]), warehouses: refs.warehouses };
    expect(linesByErpItem([{ storeId: S1, lines: [line(P1), line(C1)] }], one)).toBeNull();
    expect(linesByErpItem([{ storeId: S1, lines: [line(P1)] }, { storeId: S2, lines: [line(C1)] }], one)?.size).toBe(2);
  });
});
