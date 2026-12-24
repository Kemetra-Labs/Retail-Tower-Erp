import {
  type ReorderSuggestion,
  type ReorderSuggestionList,
  toEntryPage,
} from "@/lib/reorder-suggestions-queries";
import {
  buildReorderQuery,
  canReadReorderSuggestions,
  coverFromSearch,
  coverOptions,
  coverToSearch,
  coverWordKey,
  isZeroQuantity,
  understateReasons,
} from "@/lib/reorderSuggestionsLogic";
import { describe, expect, test } from "vitest";

/** RT-1841 the pure rules of Stock › Reorder: the target, the query, and the words a row needs. */
const STORE = "11111111-1111-4111-8111-111111111111";

function row(over: Partial<ReorderSuggestion> = {}): ReorderSuggestion {
  return {
    storeId: STORE,
    storeName: "Nasr City",
    storeStatus: "active",
    productId: "22222222-2222-4222-8222-222222222222",
    productName: "Olive oil 1L",
    stockingUnit: "bottle",
    sellableOnHand: "10.0000",
    onOrder: "0.0000",
    reorderLevel: null,
    inboundInTransit: "4.0000",
    unitsSold: "56.0000",
    unitMismatchLines: 0,
    window: { from: "2026-11-17", to: "2026-12-14" },
    coveredDays: 28,
    shortHistory: false,
    velocityPerDay: "2.0000",
    trust: {
      state: "trusted",
      reason: null,
      salesLowerStock: true,
      lastCountedAt: "2026-12-20T08:00:00Z",
    },
    coverState: "ok",
    daysOfCover: "5.0",
    askedButUnavailable: { events: 0, quantityRequested: 0 },
    velocityMayUnderstate: false,
    suggestedQuantity: "14.0000",
    ...over,
  };
}

describe("role gate", () => {
  test("mirrors the contract's roles", () => {
    expect(canReadReorderSuggestions("owner")).toBe(true);
    expect(canReadReorderSuggestions("tenant_admin")).toBe(true);
    expect(canReadReorderSuggestions("store_manager")).toBe(true);
    expect(canReadReorderSuggestions("cashier")).toBe(false);
    expect(canReadReorderSuggestions(null)).toBe(false);
  });
});

describe("target cover in the URL", () => {
  test("a whole number within 1..90 is kept; anything else is the default 14", () => {
    const of = (q: string) => coverFromSearch(new URLSearchParams(q));
    expect(of("")).toBe(14);
    expect(of("cover=30")).toBe(30);
    expect(of("cover=1")).toBe(1);
    expect(of("cover=90")).toBe(90);
    expect(of("cover=0")).toBe(14);
    expect(of("cover=91")).toBe(14);
    expect(of("cover=7.5")).toBe(14);
    expect(of("cover=-3")).toBe(14);
    expect(of("cover=abc")).toBe(14);
  });

  test("the default stays out of the URL and other parameters stay", () => {
    const base = new URLSearchParams("cover=30&x=1");
    expect(coverToSearch(base, 14).toString()).toBe("x=1");
    expect(coverToSearch(base, 45).toString()).toBe("cover=45&x=1");
  });

  test("the options are the presets plus a valid target from the URL, in order", () => {
    expect(coverOptions(14)).toEqual([7, 14, 21, 28, 45, 60, 90]);
    expect(coverOptions(10)).toEqual([7, 10, 14, 21, 28, 45, 60, 90]);
  });
});

describe("query", () => {
  test("sends the active store and a non-default target only", () => {
    expect(buildReorderQuery(14, null)).toEqual({});
    expect(buildReorderQuery(30, STORE)).toEqual({ target_cover_days: 30, store_id: STORE });
  });
});

describe("reading a row", () => {
  test("zero quantities in any form", () => {
    expect(isZeroQuantity("0.0000")).toBe(true);
    expect(isZeroQuantity("-0.0000")).toBe(true);
    expect(isZeroQuantity("0.0001")).toBe(false);
  });

  test("cover words: ok has none; the unknown reasons come from the on-hand", () => {
    expect(coverWordKey(row())).toBeNull();
    expect(coverWordKey(row({ coverState: "no_recent_sales", daysOfCover: null }))).toBe(
      "reorder.cover.noRecentSales",
    );
    expect(
      coverWordKey(row({ coverState: "unknown", daysOfCover: null, sellableOnHand: null })),
    ).toBe("reorder.cover.unknownNoRecord");
    expect(
      coverWordKey(row({ coverState: "unknown", daysOfCover: null, sellableOnHand: "-3.0000" })),
    ).toBe("reorder.cover.unknownNegative");
    expect(coverWordKey(row({ coverState: "unknown", daysOfCover: null }))).toBe(
      "reorder.cover.unknown",
    );
  });

  test("a figure the server does not trust never shows its cover (RTV-61)", () => {
    const trust = { ...row().trust, state: "not_trusted", reason: "never_counted" } as const;
    expect(coverWordKey(row({ trust }))).toBe("stockWhy.notReliable");
    expect(coverWordKey(row({ trust, coveredDays: 0 }))).toBe("stockWhy.notReliable");
    expect(coverWordKey(row({ trust, sellableOnHand: null }))).toBe(
      "reorder.cover.unknownNoRecord",
    );
    expect(coverWordKey(row({ trust, sellableOnHand: "-1.0000" }))).toBe(
      "reorder.cover.unknownNegative",
    );
  });

  test("understate reasons only when the server raised the flag", () => {
    expect(understateReasons(row({ sellableOnHand: "0.0000" }))).toEqual([]);
    expect(
      understateReasons(row({ velocityMayUnderstate: true, sellableOnHand: "0.0000" })),
    ).toEqual(["empty-shelf"]);
    expect(
      understateReasons(
        row({
          velocityMayUnderstate: true,
          sellableOnHand: "-1.0000",
          askedButUnavailable: { events: 3, quantityRequested: 5 },
        }),
      ),
    ).toEqual(["empty-shelf", "asked"]);
    expect(
      understateReasons(
        row({
          velocityMayUnderstate: true,
          askedButUnavailable: { events: 1, quantityRequested: 2 },
        }),
      ),
    ).toEqual(["asked"]);
    const trust = { ...row().trust, state: "not_trusted", reason: "never_counted" } as const;
    expect(
      understateReasons(row({ velocityMayUnderstate: true, sellableOnHand: "0.0000", trust })),
      "an untrusted figure proves no empty shelf",
    ).toEqual([]);
  });
});

describe("page shape", () => {
  const list: ReorderSuggestionList = {
    rows: [row()],
    nextCursor: "abc",
    asOf: "2026-12-15T10:00:00Z",
    targetCoverDays: 14,
    leadTimeDays: 0,
    demandChangePercent: 0,
    window: { from: "2026-11-17", to: "2026-12-14" },
    completeness: "received_only",
    gaps: ["terminals_may_hold_unsent_sales"],
    salesLowerStock: true,
  };

  test("every row carries its page's facts; the cursor is kept", () => {
    const page = toEntryPage({ status: 200, data: list });
    expect(page.data?.nextCursor).toBe("abc");
    expect(page.data?.items).toHaveLength(1);
    expect(page.data?.items[0]?.row.productName).toBe("Olive oil 1L");
    expect(page.data?.items[0]?.page.asOf).toBe("2026-12-15T10:00:00Z");
  });

  test("an error passes through untouched", () => {
    const error = { error: { code: "not_found", message: "x" } };
    expect(toEntryPage({ status: 404, error, retryAfter: undefined })).toEqual({
      status: 404,
      error,
      data: undefined,
      retryAfter: undefined,
    });
  });
});
