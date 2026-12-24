/**
 * RT-1840 — unit checks of the reorder suggestions' JavaScript side (no database): the query schema, the keyset cursor,
 * the row → wire mapping and the response window. The arithmetic itself (velocity, cover, the suggestion, the order) is
 * done in SQL `numeric` by one statement and is proven against real Postgres, hand examples included, in
 * `reorder-suggestions.http.integration.spec.ts`.
 */
import {
  ReorderSuggestionsCursorError,
  decodeReorderCursor,
  encodeReorderCursor,
  type ReorderCursorBinding,
} from "../../../src/inventory/reorder-suggestions/reorder-suggestions.cursor";
import { ConsoleReorderSuggestionsQuerySchema } from "../../../src/inventory/reorder-suggestions/reorder-suggestions.query";
import {
  REORDER_WINDOW_DAYS,
  keysetOf,
  spanOfWindows,
  toReorderSuggestion,
  type ReorderRow,
} from "../../../src/inventory/reorder-suggestions/reorder-suggestions.service";
import type { StockTrust } from "../../../src/inventory/stock-trust/stock-trust";

const TENANT = "0a000000-0000-7000-8000-000000000001";
const STORE = "0a000000-0000-7000-8000-00000000a5a1";
const PRODUCT = "0a000000-0000-7000-8000-000018400001";

const ROW: ReorderRow = {
  store_id: STORE,
  store_name: "Store X",
  store_active: true,
  product_id: PRODUCT,
  product_name: "Water",
  stocking_unit: "ea",
  on_hand_known: true,
  sellable: "10.0000",
  inbound: "4.0000",
  on_order: "0.0000",
  reorder_level: null,
  units_sold: "56.0000",
  mismatch_lines: 0,
  window_from: "2026-11-17",
  window_to: "2026-12-14",
  covered_days: 28,
  velocity: "2.0000",
  cover_state: "ok",
  days_of_cover: "5.0",
  asked_events: 0,
  asked_quantity: 0,
  may_understate: false,
  suggested: "14.0000",
  state_rank: 0,
  cover_key: "50000000000000000000000000000000000000000",
};

const TRUSTED: StockTrust = { state: "trusted", reason: null, salesLowerStock: true, lastCountedAt: "2026-12-14T09:00:00.000Z" };
const NOT_TRUSTED: StockTrust = { state: "not_trusted", reason: "never_counted", salesLowerStock: false, lastCountedAt: null };

const BINDING: ReorderCursorBinding = { tenantId: TENANT, storeId: null, targetCoverDays: 14 };

describe("RT-1840 toReorderSuggestion", () => {
  it("maps hand example 1 as the statement rendered it", () => {
    expect(toReorderSuggestion(ROW, TRUSTED)).toEqual({
      storeId: STORE,
      storeName: "Store X",
      storeStatus: "active",
      productId: PRODUCT,
      productName: "Water",
      stockingUnit: "ea",
      sellableOnHand: "10.0000",
      inboundInTransit: "4.0000",
      onOrder: "0.0000",
      reorderLevel: null,
      unitsSold: "56.0000",
      unitMismatchLines: 0,
      window: { from: "2026-11-17", to: "2026-12-14" },
      coveredDays: 28,
      shortHistory: false,
      velocityPerDay: "2.0000",
      coverState: "ok",
      daysOfCover: "5.0",
      askedButUnavailable: { events: 0, quantityRequested: 0 },
      velocityMayUnderstate: false,
      suggestedQuantity: "14.0000",
      trust: TRUSTED,
    });
  });

  it("a figure that is not trusted keeps what was recorded, without cover or suggestion (RTV-61)", () => {
    expect(toReorderSuggestion(ROW, NOT_TRUSTED)).toEqual({
      ...toReorderSuggestion(ROW, TRUSTED),
      coverState: "unknown",
      daysOfCover: null,
      suggestedQuantity: null,
      trust: NOT_TRUSTED,
    });
  });

  it("an unknown on-hand reads null, never a zero; an unknown state never suggests", () => {
    const item = toReorderSuggestion({ ...ROW, on_hand_known: false, sellable: "0.0000", cover_state: "unknown", suggested: "3.0000" }, TRUSTED);
    expect(item).toEqual(expect.objectContaining({ sellableOnHand: null, coverState: "unknown", suggestedQuantity: null, daysOfCover: null }));
  });

  it("reports a short history, an inactive store and no cover outside ok", () => {
    const item = toReorderSuggestion({ ...ROW, store_active: false, covered_days: 10, cover_state: "no_recent_sales", days_of_cover: "9.9" }, TRUSTED);
    expect(item).toEqual(expect.objectContaining({ storeStatus: "inactive", shortHistory: true, coveredDays: 10, daysOfCover: null }));
    expect(toReorderSuggestion({ ...ROW, covered_days: REORDER_WINDOW_DAYS }, TRUSTED).shortHistory).toBe(false);
  });
});

describe("RT-1840 spanOfWindows", () => {
  it("is null for no store, the window itself for one, the span for several time zones", () => {
    expect(spanOfWindows([])).toBeNull();
    expect(spanOfWindows([{ window_from: "2026-11-17", window_to: "2026-12-14" }])).toEqual({ from: "2026-11-17", to: "2026-12-14" });
    expect(
      spanOfWindows([
        { window_from: "2026-11-18", window_to: "2026-12-15" },
        { window_from: "2026-11-17", window_to: "2026-12-14" },
      ]),
    ).toEqual({ from: "2026-11-17", to: "2026-12-15" });
  });
});

describe("RT-1840 reorder cursor", () => {
  it("round-trips the keyset of a row", () => {
    const keyset = keysetOf(ROW);
    expect(decodeReorderCursor(BINDING, encodeReorderCursor(BINDING, keyset))).toEqual(keyset);
  });

  it("is bound to the tenant, the store filter and the target", () => {
    const cursor = encodeReorderCursor(BINDING, keysetOf(ROW));
    expect(() => decodeReorderCursor({ ...BINDING, tenantId: "0b000000-0000-7000-8000-000000000001" }, cursor)).toThrow(
      ReorderSuggestionsCursorError,
    );
    expect(() => decodeReorderCursor({ ...BINDING, storeId: STORE }, cursor)).toThrow(ReorderSuggestionsCursorError);
    expect(() => decodeReorderCursor({ ...BINDING, targetCoverDays: 7 }, cursor)).toThrow(ReorderSuggestionsCursorError);
  });

  it.each([
    ["not base64 json", "abc"],
    ["a payload of another shape", Buffer.from(JSON.stringify({ op: "x" })).toString("base64url")],
  ])("refuses %s", (_label, cursor) => {
    expect(() => decodeReorderCursor(BINDING, cursor)).toThrow(ReorderSuggestionsCursorError);
  });

  it("refuses a rank 1 or 2 position with a cover key", () => {
    const forged = encodeReorderCursor(BINDING, { ...keysetOf(ROW), stateRank: 1 });
    expect(() => decodeReorderCursor(BINDING, forged)).toThrow(ReorderSuggestionsCursorError);
    const fine = encodeReorderCursor(BINDING, { ...keysetOf(ROW), stateRank: 2, coverKey: "0" });
    expect(decodeReorderCursor(BINDING, fine).stateRank).toBe(2);
  });
});

describe("RT-1840 query schema", () => {
  it.each([
    [{}, true],
    [{ target_cover_days: "1" }, true],
    [{ target_cover_days: "90" }, true],
    [{ limit: "100" }, true],
    [{ cursor: "abc_-" }, true],
    [{ target_cover_days: "0" }, false],
    [{ target_cover_days: "91" }, false],
    [{ target_cover_days: ["5", "6"] }, false],
    [{ limit: "101" }, false],
    [{ cursor: "a b" }, false],
    [{ cursor: "x".repeat(1025) }, false],
    [{ page_size: "5" }, false],
  ])("%j → accepted %s", (query, accepted) => {
    expect(ConsoleReorderSuggestionsQuerySchema.safeParse(query).success).toBe(accepted);
  });

  it("lower-cases store_id and parses the integers", () => {
    expect(
      ConsoleReorderSuggestionsQuerySchema.parse({ store_id: STORE.toUpperCase(), target_cover_days: "28", limit: "7" }),
    ).toEqual({ store_id: STORE, target_cover_days: 28, limit: 7 });
  });
});
