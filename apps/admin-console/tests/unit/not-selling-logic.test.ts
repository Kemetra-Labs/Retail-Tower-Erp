import type { NotSellingRow } from "@/lib/not-selling-queries";
/**
 * RTV-143 the one suggestion a "Not selling" row gets. Every trust reason of the contract is listed
 * (`satisfies Record<Reason, ...>` fails the type check when the contract gains one).
 */
import { type NotSellingMay, latestRows, suggestionOf } from "@/lib/notSellingLogic";
import { describe, expect, test } from "vitest";
import { PRODUCT_2, STORE_2, notSellingRow } from "./not-selling-fixtures";

type Reason = NonNullable<NotSellingRow["trust"]["reason"]>;

const ALL: NotSellingMay = { counts: true, heldSales: true, offers: true };
const NONE: NotSellingMay = { counts: false, heldSales: false, offers: false };

const untrusted = (reason: Reason | null, extra: Partial<NotSellingRow> = {}): NotSellingRow =>
  notSellingRow({
    trust: { state: "not_trusted", reason, salesLowerStock: true, lastCountedAt: null },
    ...extra,
  });

const BY_REASON = {
  tracked_product: ["notSelling.do.shelf", "stockWhy.reason.tracked", null],
  never_counted: ["notSelling.do.count", "stockWhy.reason.neverCounted", "count"],
  count_unclear: ["notSelling.do.countAgain", "stockWhy.reason.countUnclear", "count"],
  stock_below_zero: ["notSelling.do.count", "stockWhy.reason.belowZero", "count"],
  last_count_not_applied: ["notSelling.do.countAgain", "stockWhy.reason.countRefused", "count"],
  count_waiting_for_approval: ["notSelling.do.approve", "stockWhy.reason.countWaiting", "counts"],
  sales_waiting_on_till: ["notSelling.do.waitTill", "stockWhy.reason.till", null],
  sale_held_back: ["notSelling.do.held", "stockWhy.reason.saleHeld", "heldSales"],
  erp_movement_not_in_stock: ["notSelling.do.erp", "stockWhy.reason.erp", "count"],
  sales_do_not_lower_stock: ["notSelling.do.countSales", "stockWhy.reason.salesOff", "count"],
  sales_not_in_stock: ["notSelling.do.countAgain", "stockWhy.reason.salesMissing", "count"],
} as const satisfies Record<Reason, readonly [string, string, string | null]>;

describe("an untrusted figure", () => {
  test.each(Object.entries(BY_REASON))("%s has its own words and link", (reason, expected) => {
    const found = suggestionOf(untrusted(reason as Reason), ALL);
    expect([found.title, found.reason, found.link]).toEqual(expected);
  });

  test("an unknown reason says check the shelf, never an offer", () => {
    const row = untrusted("brand_new_reason" as Reason);
    expect(suggestionOf(row, ALL)).toEqual({
      title: "notSelling.do.shelf",
      reason: "stockWhy.reason.other",
      link: null,
    });
    expect(suggestionOf(untrusted(null), ALL).title).toBe("notSelling.do.shelf");
  });

  test("a person who may not open counts gets the words without the link", () => {
    for (const reason of ["never_counted", "count_waiting_for_approval"] as const) {
      expect(suggestionOf(untrusted(reason), NONE).link).toBeNull();
    }
  });

  test("an inactive store offers no count", () => {
    const row = untrusted("never_counted", { storeStatus: "inactive" });
    expect(suggestionOf(row, ALL).link).toBeNull();
  });

  test("a held sale the person cannot open: count it again, or ask the owner", () => {
    const may = { ...ALL, heldSales: false };
    expect(suggestionOf(untrusted("sale_held_back"), may)).toMatchObject({
      title: "notSelling.do.heldOwnerCount",
      link: "count",
    });
  });

  test.each([
    ["no right to count", {}, NONE],
    ["an inactive store", { storeStatus: "inactive" }, { ...ALL, heldSales: false }],
  ] as const)("%s: the words never offer a count that has no button", (_name, patch, may) => {
    expect(suggestionOf(untrusted("sale_held_back", patch), may)).toMatchObject({
      title: "notSelling.do.heldOwner",
      link: null,
    });
    expect(suggestionOf(untrusted("erp_movement_not_in_stock", patch), may)).toMatchObject({
      title: "notSelling.do.erpOwner",
      link: null,
    });
  });
});

describe("batch and serial products", () => {
  test.each(["batch", "serial"] as const)("%s says check the shelf, whatever else", (mode) => {
    const rows = [
      notSellingRow({ trackingMode: mode }),
      untrusted("never_counted", { trackingMode: mode }),
      notSellingRow({
        trackingMode: mode,
        askedButUnavailable: { events: 3, quantityRequested: 3 },
      }),
    ];
    for (const row of rows) {
      const found = suggestionOf(row, ALL);
      expect(found.title).toBe("notSelling.do.shelf");
      expect(found.link).toBeNull();
    }
  });

  test("the tracked_product reason alone is enough", () => {
    expect(suggestionOf(untrusted("tracked_product"), ALL).link).toBeNull();
  });
});

describe("a trusted figure, first match wins", () => {
  const asked = { events: 2, quantityRequested: 5 };

  test("asked and turned away: count first, even when the unit cannot be told", () => {
    const row = notSellingRow({ askedButUnavailable: asked, salesState: "cannot_tell" });
    expect(suggestionOf(row, ALL)).toEqual({
      title: "notSelling.do.asked",
      reason: null,
      link: "count",
    });
  });

  test("the trust reason comes before asked", () => {
    const row = untrusted("sales_waiting_on_till", { askedButUnavailable: asked });
    expect(suggestionOf(row, ALL).title).toBe("notSelling.do.waitTill");
  });

  test("another unit: check how it is sold", () => {
    expect(suggestionOf(notSellingRow({ salesState: "cannot_tell" }), ALL)).toEqual({
      title: "notSelling.do.unit",
      reason: null,
      link: null,
    });
  });

  test("otherwise consider an offer", () => {
    expect(suggestionOf(notSellingRow(), ALL)).toEqual({
      title: "notSelling.do.offer",
      reason: null,
      link: "offer",
    });
  });

  test.each([
    ["sold and all returned", { soldLines: 2 }, ALL],
    ["sold, and more came back", { soldLines: 1, unitsSold: "-1.0000" }, ALL],
    ["a return of an older sale", { unitsSold: "-2.0000" }, ALL],
    ["no right to make offers", {}, NONE],
    ["inactive store", { storeStatus: "inactive" }, ALL],
    ["withdrawn product", { catalogStatus: "retired" }, ALL],
    ["inactive product", { catalogStatus: "inactive" }, ALL],
    ["not offered at this store", { catalogStatus: "not_at_store" }, ALL],
  ] as const)("%s: look at it, no offer", (_name, patch, may) => {
    expect(suggestionOf(notSellingRow(patch), may)).toEqual({
      title: "notSelling.do.look",
      reason: null,
      link: null,
    });
  });
});

test("a product that comes back on a later page is listed once, with the latest answer", () => {
  const first = notSellingRow();
  const other = notSellingRow({ productId: PRODUCT_2 });
  const elsewhere = notSellingRow({ storeId: STORE_2 });
  const later = notSellingRow({ salesState: "cannot_tell" });
  expect(latestRows([{ rows: [first, other] }, { rows: [elsewhere, later] }])).toEqual([
    later,
    other,
    elsewhere,
  ]);
});
