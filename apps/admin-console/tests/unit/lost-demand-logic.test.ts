import { ar } from "@/i18n/messages/ar";
import { lostDemand as arLostDemand } from "@/i18n/messages/ar/lostDemand";
import { en } from "@/i18n/messages/en";
import { lostDemand as enLostDemand } from "@/i18n/messages/en/lostDemand";
import { lostDemandRangeProblem, mapLostDemandError } from "@/lib/lost-demand-queries";
import {
  buildLostDemandQuery,
  canReadLostDemand,
  isOutOfStockRow,
  paramsFromSearch,
  paramsToSearch,
  productIdsOf,
  subjectOf,
  validateLostDemandRange,
} from "@/lib/lostDemandLogic";
import { describe, expect, test } from "vitest";

/** RT-1835 pure rules of Insights › Lost demand: the gate, the URL, the query, rows and errors. */
const FALLBACK = { from: "2026-10-16", to: "2026-10-23" };
const row = (key: Record<string, string>) =>
  ({ key, events: 1, quantity: 1, firstSeenDay: "2026-10-16", lastSeenDay: "2026-10-16" }) as never;

describe("gate", () => {
  test("the contract's three roles only", () => {
    for (const r of ["owner", "tenant_admin", "store_manager"])
      expect(canReadLostDemand(r)).toBe(true);
    for (const r of ["cashier", "store_staff", "", null, undefined]) {
      expect(canReadLostDemand(r)).toBe(false);
    }
  });
});

describe("URL and query", () => {
  test("defaults: the fallback range, item, both reasons", () => {
    expect(paramsFromSearch(new URLSearchParams(), FALLBACK)).toEqual({
      ...FALLBACK,
      groupBy: "item",
      reason: undefined,
    });
  });

  test("unknown group_by and reason fall back; known ones are kept", () => {
    const p = paramsFromSearch(new URLSearchParams("group_by=week&reason=stolen"), FALLBACK);
    expect(p.groupBy).toBe("item");
    expect(p.reason).toBeUndefined();
    const q = paramsFromSearch(
      new URLSearchParams("from=2026-09-01&to=2026-09-30&group_by=store&reason=not_carried"),
      FALLBACK,
    );
    expect(q).toEqual({
      from: "2026-09-01",
      to: "2026-09-30",
      groupBy: "store",
      reason: "not_carried",
    });
  });

  test("the URL leaves the defaults out and round-trips", () => {
    expect(paramsToSearch({ ...FALLBACK, groupBy: "item" }).toString()).toBe(
      "from=2026-10-16&to=2026-10-23",
    );
    const s = paramsToSearch({ ...FALLBACK, groupBy: "day", reason: "out_of_stock" });
    expect(s.toString()).toBe("from=2026-10-16&to=2026-10-23&group_by=day&reason=out_of_stock");
    expect(paramsFromSearch(s, FALLBACK)).toEqual({
      ...FALLBACK,
      groupBy: "day",
      reason: "out_of_stock",
    });
  });

  test("store_id only with an active store; reason only when picked", () => {
    expect(buildLostDemandQuery({ ...FALLBACK, groupBy: "item" }, null)).toEqual({
      ...FALLBACK,
      group_by: "item",
    });
    expect(
      buildLostDemandQuery({ ...FALLBACK, groupBy: "reason", reason: "out_of_stock" }, "s1"),
    ).toEqual({
      ...FALLBACK,
      group_by: "reason",
      reason: "out_of_stock",
      store_id: "s1",
    });
  });
});

describe("range rule (92 days inclusive)", () => {
  test("91 days apart is fine, 92 is too wide, reversed and bad dates are refused", () => {
    expect(lostDemandRangeProblem({ from: "2026-07-24", to: "2026-10-23" })).toBeNull();
    expect(lostDemandRangeProblem({ from: "2026-07-23", to: "2026-10-23" })).toBe("range-too-wide");
    expect(lostDemandRangeProblem({ from: "2026-10-23", to: "2026-10-22" })).toBe("to-before-from");
    expect(lostDemandRangeProblem({ from: "2026-02-30", to: "2026-10-22" })).toBeNull();
    expect(validateLostDemandRange({ from: "2026-07-23", to: "2026-10-23" })).toEqual({
      to: "lostDemand.range.tooWide",
    });
    expect(validateLostDemandRange({ from: "2026-02-30", to: "2026-10-22" })).toEqual({
      from: "sales.filter.dateInvalid",
    });
    expect(validateLostDemandRange(FALLBACK)).toEqual({});
  });
});

describe("rows", () => {
  test("each key reads as exactly one subject", () => {
    expect(subjectOf({ productId: "p" })).toEqual({ kind: "product", id: "p" });
    expect(subjectOf({ barcode: "622" })).toEqual({ kind: "barcode", code: "622" });
    expect(subjectOf({ descriptionNormalized: "x" })).toEqual({ kind: "text", text: "x" });
    expect(subjectOf({ reason: "not_carried" })).toEqual({ kind: "reason", reason: "not_carried" });
    expect(subjectOf({ storeId: "s" })).toEqual({ kind: "store", id: "s" });
    expect(subjectOf({ day: "2026-10-16" })).toEqual({ kind: "day", day: "2026-10-16" });
    expect(subjectOf({} as never)).toEqual({ kind: "unknown" });
  });

  test("product ids once each, in row order", () => {
    expect(
      productIdsOf([
        row({ productId: "b" }),
        row({ barcode: "1" }),
        row({ productId: "a" }),
        row({ productId: "b" }),
      ]),
    ).toEqual(["b", "a"]);
  });

  test("out of stock: the reason row, or a product row under the out_of_stock filter", () => {
    expect(isOutOfStockRow(row({ reason: "out_of_stock" }), undefined)).toBe(true);
    expect(isOutOfStockRow(row({ reason: "not_carried" }), undefined)).toBe(false);
    expect(isOutOfStockRow(row({ productId: "p" }), undefined)).toBe(false);
    expect(isOutOfStockRow(row({ productId: "p" }), "out_of_stock")).toBe(true);
    expect(isOutOfStockRow(row({ barcode: "1" }), "out_of_stock")).toBe(false);
    expect(isOutOfStockRow(row({ productId: "p" }), "not_carried")).toBe(false);
  });
});

describe("error mapping", () => {
  const q = { ...FALLBACK, group_by: "item" as const };
  test("400: range when the sent range breaks the rule, else field", () => {
    expect(mapLostDemandError({ status: 400, query: { ...q, from: "2026-01-01" } })).toEqual({
      kind: "range",
      problem: "range-too-wide",
      requestId: undefined,
    });
    expect(mapLostDemandError({ status: 400, query: q })).toEqual({
      kind: "field",
      requestId: undefined,
    });
  });
  test("404, 429 and 5xx as the shared Insights renders", () => {
    expect(mapLostDemandError({ status: 404 })).toEqual({ kind: "not-found" });
    expect(mapLostDemandError({ status: 429 })).toEqual({ kind: "rate-limited" });
    expect(mapLostDemandError({ status: 503 }).kind).toBe("server");
  });
});

describe("copy", () => {
  test("Arabic and English define the same lost-demand keys, all in the merged catalogs", () => {
    const arKeys = Object.keys(arLostDemand).sort();
    expect(Object.keys(enLostDemand).sort()).toEqual(arKeys);
    for (const k of arKeys) {
      expect(ar[k as keyof typeof ar], k).toBeTruthy();
      expect(en[k as keyof typeof en], k).toBeTruthy();
    }
  });
});
