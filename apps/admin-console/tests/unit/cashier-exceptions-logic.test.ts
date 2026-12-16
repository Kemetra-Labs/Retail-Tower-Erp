import { ar } from "@/i18n/messages/ar";
import { en } from "@/i18n/messages/en";
import type {
  CashierExceptionSummary,
  ExceptionRate,
  OperatorExceptions,
} from "@/lib/cashier-exceptions-queries";
import { toCashierPage } from "@/lib/cashier-exceptions-queries";
import {
  RATE_IDS,
  buildCashierQuery,
  canReadCashierExceptions,
  gapKey,
  operatorIdsOf,
  rangeFromSearch,
  ratePercent,
  rateView,
  receiptsLink,
  validateCashierRange,
} from "@/lib/cashierExceptionsLogic";
import { buildListQuery, emptyFilters } from "@/sales-core/saleFilters";
import { describe, expect, test } from "vitest";

/** RT-1838 the pure rules of Insights › Cashier exceptions: no rate is computed, ranked or zeroed here. */
const S1 = "0195a3c4-0000-7000-8000-0000000c5001";
const S2 = "0195a3c4-0000-7000-8000-0000000c5002";
const U1 = "0195a3c4-0000-7000-8000-00000000e001";

const rate = (over: Partial<ExceptionRate> = {}): ExceptionRate => ({
  numerator: 3,
  denominator: 60,
  rate: "0.0500",
  state: "ok",
  ...over,
});

describe("gate", () => {
  test("the contract's roles only", () => {
    for (const r of ["owner", "tenant_admin", "store_manager"]) {
      expect(canReadCashierExceptions(r)).toBe(true);
    }
    for (const r of ["store_staff", "cashier", "", null, undefined]) {
      expect(canReadCashierExceptions(r)).toBe(false);
    }
  });
});

describe("range", () => {
  test("92 days inclusive is the limit; 93 is refused at To", () => {
    expect(validateCashierRange({ from: "2026-01-01", to: "2026-04-02" })).toEqual({});
    expect(validateCashierRange({ from: "2026-01-01", to: "2026-04-03" })).toEqual({
      to: "cashierExceptions.range.tooWide",
    });
  });

  test("reversed and non-calendar dates", () => {
    expect(validateCashierRange({ from: "2026-02-10", to: "2026-02-01" })).toEqual({
      to: "sales.filter.rangeReversed",
    });
    expect(validateCashierRange({ from: "2026-02-30", to: "2026-03-01" })).toEqual({
      from: "sales.filter.dateInvalid",
    });
  });

  test("the URL's period, else the fallback; the query names the active store only", () => {
    const fb = { from: "2026-10-16", to: "2026-10-23" };
    expect(rangeFromSearch(new URLSearchParams(""), fb)).toEqual(fb);
    expect(rangeFromSearch(new URLSearchParams("from=2026-09-01&to=2026-09-30"), fb)).toEqual({
      from: "2026-09-01",
      to: "2026-09-30",
    });
    expect(buildCashierQuery(fb, null)).toEqual(fb);
    expect(buildCashierQuery(fb, S1)).toEqual({ ...fb, store_id: S1 });
  });
});

describe("rates", () => {
  test("a percentage moves the decimal point, nothing is rounded", () => {
    expect(ratePercent("0.0500")).toBe("5.00%");
    expect(ratePercent("0.0000")).toBe("0.00%");
    expect(ratePercent("1.2345")).toBe("123.45%");
    expect(ratePercent("0.1234")).toBe("12.34%");
    expect(ratePercent("oops")).toBe("oops");
  });

  test("a null rate is words, never 0%: too few sales below the floor, else nothing to measure", () => {
    expect(rateView(rate(), "ok")).toEqual({ kind: "ok", percent: "5.00%" });
    const hidden = rate({ rate: null, state: "insufficient_sample" });
    expect(rateView(hidden, "insufficient_sample")).toEqual({ kind: "too-few" });
    expect(rateView({ ...hidden, numerator: 0, denominator: 0 }, "ok")).toEqual({
      kind: "no-base",
    });
  });

  test("the six rates in the contract's order", () => {
    expect(RATE_IDS).toEqual([
      "voids",
      "returnsProcessed",
      "discountedSales",
      "managerApprovals",
      "forcedCloses",
      "closesWithVariance",
    ]);
  });

  test("every gap has words; an unknown one still says something", () => {
    expect(gapKey("unsynced_till_facts")).toBe("cashierExceptions.gap.unsynced");
    expect(gapKey("manual_discounts_provenance")).toBe("cashierExceptions.gap.discounts");
    expect(gapKey("manager_approvals_provenance")).toBe("cashierExceptions.gap.approvals");
    expect(gapKey("something_new")).toBe("cashierExceptions.gap.other");
  });
});

describe("drill-down", () => {
  test("Receipts of that store, that operator, on the last day of the period", () => {
    expect(receiptsLink({ storeRef: S1, operatorUserRef: U1 }, "2026-10-23")).toBe(
      `/next/sales/receipts?store=${S1}&date=2026-10-23&operator=${U1}`,
    );
    expect(receiptsLink({ storeRef: S1, operatorUserRef: "nope" }, "2026-10-23")).toBeNull();
  });

  test("the sales list sends operator_user_id only when set", () => {
    const f = { ...emptyFilters(), storeId: S1, fromDate: "2026-10-23", toDate: "2026-10-23" };
    expect(buildListQuery(f)).not.toHaveProperty("operator_user_id");
    expect(buildListQuery({ ...f, operatorUserId: U1 }).operator_user_id).toBe(U1);
  });

  test("operator ids once each, in row order", () => {
    expect(
      operatorIdsOf([{ operatorUserRef: U1 }, { operatorUserRef: S2 }, { operatorUserRef: U1 }]),
    ).toEqual([U1, S2]);
  });
});

describe("page shape", () => {
  const op = (storeRef: string): OperatorExceptions =>
    ({ storeRef, operatorUserRef: U1 }) as OperatorExceptions;
  test("each row carries its own store's peer reference, in the server's order", () => {
    const summary = {
      scope: "all_in_scope",
      storeRef: null,
      from: "2026-10-16",
      to: "2026-10-23",
      asOf: "2026-10-23T08:30:00Z",
      completeness: "received_only",
      sampleFloor: 30,
      gaps: ["unsynced_till_facts"],
      stores: [{ storeRef: S2.toUpperCase() }, { storeRef: S1 }],
      operators: [op(S2), op(S1)],
      nextCursor: "abc",
    } as unknown as CashierExceptionSummary;
    const page = toCashierPage({ status: 200, data: summary }).data;
    expect(page?.nextCursor).toBe("abc");
    expect(page?.items.map((e) => e.peer?.storeRef)).toEqual([S2.toUpperCase(), S1]);
    expect(page?.items[0].page.sampleFloor).toBe(30);
    expect(toCashierPage({ status: 404 }).data).toBeUndefined();
  });
});

test("Arabic and English carry the same keys", () => {
  const keys = (m: Record<string, unknown>) =>
    Object.keys(m)
      .filter((k) => k.startsWith("cashierExceptions."))
      .sort();
  expect(keys(en)).toEqual(keys(ar));
  expect(keys(ar).length).toBeGreaterThan(30);
});
