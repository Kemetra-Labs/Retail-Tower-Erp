/**
 * RT-1837 — the per-cashier exception summary's pure parts: the query schema (92-day inclusive cap, strict keys,
 * page size), the cursor binding, the projection of the SQL row (contract rate order, `state` derived from `rate`,
 * null medians), the gaps and the audit metadata. No DB.
 */
import { cashierExceptionsAuditOf } from "../../src/console-sales/console-cashier-exceptions.controller";
import {
  CASHIER_EXCEPTIONS_SAMPLE_FLOOR,
  CashierExceptionQuerySchema,
  decodeCashierExceptionCursor,
  encodeCashierExceptionCursor,
  InvalidCashierExceptionCursorError,
  type CashierExceptionCursorBinding,
} from "../../src/console-sales/console-cashier-exceptions.query";
import {
  EXCEPTION_RATE_NAMES,
  gapsOf,
  toOperatorExceptions,
  toStorePeerReference,
} from "../../src/console-sales/console-cashier-exceptions.service";

const TENANT = "0a000000-0000-7000-8000-000000183701";
const STORE = "0a000000-0000-7000-8000-000000183702";
const OPERATOR = "0a000000-0000-7000-8000-000000183703";
const BASE = { from: "2027-01-01", to: "2027-03-31" };
const parse = (q: Record<string, unknown>) => CashierExceptionQuerySchema.safeParse(q);

describe("RT-1837 cashier exceptions — query schema", () => {
  it("accepts an inclusive range of exactly 92 business days and refuses 93", () => {
    expect(parse({ from: "2027-01-01", to: "2027-04-02" }).success).toBe(true); // 91 days apart: 92 dates
    expect(parse({ from: "2027-01-01", to: "2027-04-03" }).success).toBe(false);
    expect(parse({ from: "2027-01-02", to: "2027-01-01" }).success).toBe(false);
    expect(parse({ from: "2027-01-01", to: "2027-01-01" }).success).toBe(true);
  });

  it("is wider than the 31-day sales bound (its own refine)", () => {
    expect(parse({ from: "2027-01-01", to: "2027-02-15" }).success).toBe(true);
  });

  it("requires from and to, refuses unknown and repeated keys and a non-calendar date", () => {
    expect(parse({ from: "2027-01-01" }).success).toBe(false);
    expect(parse({ ...BASE, tenant_id: TENANT }).success).toBe(false);
    expect(parse({ ...BASE, store_id: [STORE, STORE] }).success).toBe(false);
    expect(parse({ from: "2027-02-30", to: "2027-03-01" }).success).toBe(false);
  });

  it("lower-cases store_id and bounds page_size to 1..200", () => {
    const parsed = CashierExceptionQuerySchema.parse({ ...BASE, store_id: STORE.toUpperCase(), page_size: "200" });
    expect(parsed.store_id).toBe(STORE);
    expect(parsed.page_size).toBe(200);
    expect(parse({ ...BASE, page_size: "201" }).success).toBe(false);
    expect(parse({ ...BASE, page_size: "0" }).success).toBe(false);
  });

  it("states the owner-delegated sample floor of 30 received sales", () => {
    expect(CASHIER_EXCEPTIONS_SAMPLE_FLOOR).toBe(30);
  });
});

describe("RT-1837 cashier exceptions — cursor binding", () => {
  const binding: CashierExceptionCursorBinding = { tenantId: TENANT, storeId: null, ...BASE, pageSize: 100 };
  const after = { storeId: STORE, operatorUserId: OPERATOR };

  it("round-trips the last (store, operator) pair", () => {
    expect(decodeCashierExceptionCursor(binding, encodeCashierExceptionCursor(binding, after))).toEqual(after);
  });

  it.each<[string, Partial<CashierExceptionCursorBinding>]>([
    ["another tenant", { tenantId: STORE }],
    ["a store", { storeId: STORE }],
    ["another from", { from: "2027-01-02" }],
    ["another to", { to: "2027-03-30" }],
    ["another page size", { pageSize: 50 }],
  ])("refuses a cursor reused with %s", (_label, change) => {
    const cursor = encodeCashierExceptionCursor(binding, after);
    expect(() => decodeCashierExceptionCursor({ ...binding, ...change }, cursor)).toThrow(InvalidCashierExceptionCursorError);
  });

  it("refuses garbage and an extra key", () => {
    expect(() => decodeCashierExceptionCursor(binding, "bm90LWpzb24")).toThrow(InvalidCashierExceptionCursorError);
    const good = JSON.parse(Buffer.from(encodeCashierExceptionCursor(binding, after), "base64url").toString("utf8"));
    const extra = Buffer.from(JSON.stringify({ ...good, rank: 1 })).toString("base64url");
    expect(() => decodeCashierExceptionCursor(binding, extra)).toThrow(InvalidCashierExceptionCursorError);
  });
});

describe("RT-1837 cashier exceptions — projection", () => {
  const counts = {
    storeRef: STORE,
    operatorUserRef: OPERATOR,
    receivedSales: 40,
    voids: 2,
    returnsProcessed: 0,
    discountedSales: 4,
    manualDiscountLines: 5,
    managerApprovals: 0,
    forcedCloses: 1,
    shiftsClosed: 2,
    countedCloses: 0,
    closesWithVariance: 0,
    absVarianceByCurrency: [],
  };
  const rates = [
    { metric: "closesWithVariance", numerator: 0, denominator: 0, rate: null },
    { metric: "voids", numerator: 2, denominator: 40, rate: "0.0500" },
    { metric: "returnsProcessed", numerator: 0, denominator: 40, rate: "0.0000" },
    { metric: "discountedSales", numerator: 4, denominator: 40, rate: "0.1000" },
    { metric: "managerApprovals", numerator: 0, denominator: 40, rate: "0.0000" },
    { metric: "forcedCloses", numerator: 1, denominator: 2, rate: "0.5000" },
  ] as never;

  it("orders the rates as the contract does and derives state from rate", () => {
    const out = toOperatorExceptions({ ...counts, eligible: true, rates });
    expect(Object.keys(out.rates)).toEqual([...EXCEPTION_RATE_NAMES]);
    expect(out.rates.voids).toEqual({ numerator: 2, denominator: 40, rate: "0.0500", state: "ok" });
    expect(out.rates.closesWithVariance).toEqual({ numerator: 0, denominator: 0, rate: null, state: "insufficient_sample" });
    expect(out.sampleState).toBe("ok");
    expect(out).not.toHaveProperty("eligible");
  });

  it("marks an operator below the floor insufficient_sample", () => {
    expect(toOperatorExceptions({ ...counts, receivedSales: 29, eligible: false, rates }).sampleState).toBe("insufficient_sample");
  });

  it("fails loudly when the read misses a rate", () => {
    expect(() => toOperatorExceptions({ ...counts, eligible: true, rates: [] })).toThrow(/rate voids missing/);
  });

  it("gives every rate a median, null when no operator of the store has it", () => {
    const store = toStorePeerReference({
      storeRef: STORE,
      storeTimezone: "Africa/Cairo",
      operatorCount: 3,
      eligibleOperators: 2,
      medians: [{ metric: "voids", median: "0.0750", eligible: 2 }],
    });
    expect(Object.keys(store.medians)).toEqual([...EXCEPTION_RATE_NAMES]);
    expect(store.medians.voids).toEqual({ median: "0.0750", eligibleOperators: 2 });
    expect(store.medians.forcedCloses).toEqual({ median: null, eligibleOperators: 0 });
  });
});

describe("RT-1837 cashier exceptions — gaps and audit metadata", () => {
  it("always states unsynced facts; adds the audit retention gap only before the 365-day horizon", () => {
    const asOf = new Date("2027-12-31T12:00:00Z");
    expect(gapsOf("2027-01-01", asOf)).toEqual(["unsynced_till_facts"]);
    expect(gapsOf("2026-12-31", asOf)).toEqual(["unsynced_till_facts"]);
    expect(gapsOf("2026-12-30", asOf)).toEqual(["unsynced_till_facts", "manager_approvals_retention"]);
  });

  it("records the request shape and the row count; no figure, no operator id", () => {
    const query = CashierExceptionQuerySchema.parse({ ...BASE, store_id: STORE, cursor: "abc" });
    const meta = cashierExceptionsAuditOf(query, 7);
    expect(meta).toEqual({
      scope: "store",
      store_id: STORE,
      from: BASE.from,
      to: BASE.to,
      page_size: 100,
      continued: true,
      operator_count: 7,
    });
    expect(JSON.stringify(meta)).not.toContain(OPERATOR);
  });
});
