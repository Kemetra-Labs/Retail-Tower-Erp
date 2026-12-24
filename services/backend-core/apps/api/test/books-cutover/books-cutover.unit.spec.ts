/**
 * RT-1702 — the pure rules of the books cutover: the balance, the 400 rules the schema cannot express, the store part
 * split, the deployment gate and the status derived from the posting rows. No database.
 */
import type { CutoverPartState } from "../../src/erp-sync";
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
  it("is zero for a balanced batch, exactly, including six-decimal quantities", () => {
    expect(batchImbalance(batch())).toBe(0n);
    const fine = batch({
      stock: [{ storeId: S1, lines: [{ productId: P1, quantity: "0.333333", unit: "kg", unitCost: "3", zeroCostConfirmed: false }] }],
      receivables: [],
      payables: [],
      journalLines: [{ accountRef: "Capital Stock - T", debit: "0", credit: "1" }],
    });
    // 0.999999 of stock against a credit of 1: off by 0.000001, never rounded away.
    expect(batchImbalance(fine)).toBe(-10000n);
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
  kind: "opening_stock",
  storeId: S1,
  status: "pending",
  rejectionCategory: null,
  rejectionMessage: null,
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
    expect([done.status, done.replaceable]).toEqual(["posted", false]);
  });

  it("is failed with the Connector's code, replaceable only when nothing posted and no stock part waits", () => {
    const rejected = part({ status: "permanently_rejected", rejectionCategory: "validation", rejectionMessage: "uom_mismatch: unit" });
    const ledger = part({ kind: "opening_ledger", storeId: null });
    const failed = batchView([rejected, ledger]);
    expect([failed.status, failed.failureCode, failed.replaceable]).toEqual(["failed", "uom_mismatch", true]);
    expect(failed.stores[0]).toEqual({ storeId: S1, status: "failed", failureCode: "uom_mismatch" });
    expect(batchView([rejected, part({ storeId: S2 }), ledger]).replaceable).toBe(false);
    expect(batchView([rejected, part({ storeId: S2, status: "posted" }), ledger]).replaceable).toBe(false);
    const ledgerFailed = batchView([
      part({ status: "posted" }),
      { ...ledger, status: "permanently_rejected", rejectionCategory: "validation", rejectionMessage: "temporary_opening_not_zero: 5" },
    ]);
    expect([ledgerFailed.status, ledgerFailed.failureCode, ledgerFailed.replaceable]).toEqual([
      "failed",
      "temporary_opening_not_zero",
      false,
    ]);
  });

  it("falls back to the rejection category when the message carries no code", () => {
    expect(failureCodeOf(part({ rejectionCategory: "retry_budget_exhausted", rejectionMessage: null }))).toBe("retry_budget_exhausted");
  });
});
