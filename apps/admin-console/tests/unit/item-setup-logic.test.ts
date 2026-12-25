import type { NeedsDecisionReason } from "@/lib/item-setup-queries";
import { SETUP_MAX_UNIT, cleanUnit, setupFilterOf, takesUnit } from "@/lib/itemSetupLogic";
import { booksAccess } from "@/next/books/logic";
import { setupCopyFor } from "@/next/books/setupCopy";
import { describe, expect, test } from "vitest";

/** RTV-147 the item setup page's pure rules, its copy, and who is offered the view. */
const isReason = (value: string): value is NeedsDecisionReason =>
  Object.hasOwn(setupCopyFor("en").reasons, value);
const filter = (search: string) => setupFilterOf(new URLSearchParams(search), isReason);

describe("the list's filter from the URL", () => {
  test("a known status and reason are kept", () => {
    expect(filter("status=ready")).toEqual({ status: "ready" });
    expect(filter("status=needs_decision&reason=unit_unknown")).toEqual({
      status: "needs_decision",
      reason: "unit_unknown",
    });
  });
  test("an unknown value is dropped, and a reason counts only beside needs_decision", () => {
    expect(filter("")).toEqual({});
    expect(filter("status=other&reason=unit_unknown")).toEqual({});
    expect(filter("reason=unit_unknown")).toEqual({});
    expect(filter("status=ready&reason=unit_unknown")).toEqual({ status: "ready" });
    expect(filter("status=needs_decision&reason=constructor")).toEqual({
      status: "needs_decision",
    });
  });
});

describe("choosing a unit", () => {
  test("is for a product whose stock records have none", () => {
    expect(takesUnit({ reason: "unit_unknown", units: [], chosenUnit: null })).toBe(true);
    expect(takesUnit({ reason: "several_matches", units: ["قطعة"], chosenUnit: "قطعة" })).toBe(
      true,
    );
  });
  test("is not for one with a stock unit, even over an earlier choice", () => {
    expect(takesUnit({ reason: null, units: ["قطعة"], chosenUnit: null })).toBe(false);
    expect(takesUnit({ reason: null, units: ["قطعة"], chosenUnit: "علبة" })).toBe(false);
    expect(takesUnit({ reason: "units_differ", units: ["قطعة", "علبة"], chosenUnit: "قطعة" })).toBe(
      false,
    );
    expect(takesUnit({ reason: "serial_tracked", units: [], chosenUnit: null })).toBe(false);
  });
  test("drops outer spaces and refuses an empty or a too long unit", () => {
    expect(cleanUnit("  قطعة ")).toBe("قطعة");
    expect(cleanUnit("   ")).toBeNull();
    expect(cleanUnit("x".repeat(SETUP_MAX_UNIT))).toHaveLength(SETUP_MAX_UNIT);
    expect(cleanUnit("x".repeat(SETUP_MAX_UNIT + 1))).toBeNull();
  });
});

test("the view is for an owner or tenant admin with every store", () => {
  expect(booksAccess("owner").setup).toBe(true);
  expect(booksAccess("tenant_admin", false).setup).toBe(true);
  expect(booksAccess("owner", true).setup).toBe(false);
  expect(booksAccess("store_manager").setup).toBe(false);
  // Links stays as it was for a member limited to some stores.
  expect(booksAccess("owner", true).links).toBe(true);
});

/** Every string of a copy object, a function called with a sample argument. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value === "function") return [String(value("5", 5))];
  return Object.values(value as object).flatMap(strings);
}
const keys = (value: unknown, at = ""): string[] =>
  typeof value === "object" && value !== null
    ? Object.entries(value).flatMap(([k, v]) => keys(v, `${at}.${k}`))
    : [at];

describe("the copy", () => {
  const [ar, en] = [setupCopyFor("ar"), setupCopyFor("en")];
  test("both languages say the same things, and nothing is empty", () => {
    expect(keys(ar).sort()).toEqual(keys(en).sort());
    expect([...strings(ar), ...strings(en)].filter((s) => s.trim() === "")).toEqual([]);
  });
  test("a shop is المتجر, never الفرع", () => {
    expect(strings(ar).filter((s) => s.includes("فرع"))).toEqual([]);
  });
  test("counts read as Arabic does", () => {
    expect([1, 2, 5, 11, 100].map(ar.selected)).toEqual([
      "منتج واحد محدد",
      "منتجان محددان",
      "5 منتجات محددة",
      "11 منتجًا محددًا",
      "100 منتج محدد",
    ]);
  });
});
