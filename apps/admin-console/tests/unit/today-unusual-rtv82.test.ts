/**
 * RTV-82 — Today's "stores out of pattern" row: the server judges, the Console shows its figures.
 */
import { unusualFoundOf } from "@/attention/todayPanels";
import { targetHref } from "@/next/today/RecordPanel";
import { SOURCES } from "@/next/today/queue";
import { describe, expect, it } from "vitest";

const store = (storeRef: string, findings: object[]) => ({
  storeRef,
  storeName: `Store ${storeRef}`,
  storeTimezone: "Africa/Cairo",
  businessDate: "2026-12-23",
  weeksCompared: 8,
  mayBeIncomplete: false,
  findings,
});

const finding = { kind: "sales_below", currencyCode: "EGP", value: "20.0000", usual: "100.0000" };

describe("unusualFoundOf", () => {
  it("counts stores and keeps one record per finding with the store's facts", () => {
    const found = unusualFoundOf({
      stores: [store("a", [finding, { ...finding, kind: "reversals_above", value: "4" }])],
      truncated: false,
    });
    expect(found?.count).toEqual({ kind: "exact", count: 1 });
    expect(found?.storeIds).toEqual(["a"]);
    expect(found?.sample).toMatchObject([
      { storeName: "Store a", businessDate: "2026-12-23", kind: "sales_below", usual: "100.0000" },
      { kind: "reversals_above", value: "4" },
    ]);
  });

  it("reads a capped list as at least, nothing found as none, and a foreign body as unreadable", () => {
    expect(unusualFoundOf({ stores: [store("a", [finding])], truncated: true })?.count).toEqual({
      kind: "atLeast",
      count: 1,
    });
    expect(unusualFoundOf({ stores: [], truncated: false })?.count).toEqual({ kind: "none" });
    expect(unusualFoundOf({ error: {} })).toBeUndefined();
  });
});

describe("the unusual row", () => {
  it("is judged on the last full day and is read by the three Console roles only", () => {
    const def = SOURCES.find((s) => s.id === "unusual");
    expect(def?.period).toBe("day");
    for (const role of ["owner", "tenant_admin", "store_manager"]) {
      expect(def?.canRead({ role, access: "all" })).toBe(true);
    }
    expect(def?.canRead({ role: "store_staff", access: "all" })).toBe(false);
  });

  it("opens one store's receipts, or Sales for several", () => {
    expect(targetHref("unusual", ["a"], "")).toBe("/next/sales/receipts?store=a");
    expect(targetHref("unusual", ["a", "b"], "")).toBe("/next/sales");
  });
});
