import { RUNOUT_DAYS, runoutFoundOf } from "@/attention/todayPanels";
import type { StockPanel } from "@/attention/useOverviewPanels";
import type { PanelState } from "@/attention/usePanelQuery";
import type { ReorderSuggestion } from "@/lib/reorder-suggestions-queries";
import { targetHref } from "@/next/today/RecordPanel";
import { rowCopyOf, todayCopyFor } from "@/next/today/copy";
import {
  type Ctx,
  type Reading,
  type Readings,
  SOURCES,
  type SourceId,
  buildQueue,
  dotTone,
  typesForStore,
} from "@/next/today/queue";
import { lowReadingOf, stockReadingOf } from "@/next/today/useTodayReads";
import { describe, expect, test } from "vitest";

/** RTV-39: "running out soon" and the ERPNext stock row of a business that maps no warehouse. */
const NONE: Reading = { status: "ready", count: { kind: "none" }, storeIds: [] };
const quiet = Object.fromEntries(SOURCES.map((s) => [s.id, NONE])) as Record<SourceId, Reading>;
const owner: Ctx = { role: "owner", access: "all" };
const manager: Ctx = { role: "store_manager", access: "specific" };

const row = (over: Partial<ReorderSuggestion> = {}): ReorderSuggestion => ({
  storeId: "s1",
  storeName: "Maadi",
  storeStatus: "active",
  productId: "p1",
  productName: "Rice",
  stockingUnit: "ea",
  sellableOnHand: "5.0000",
  inboundInTransit: "0.0000",
  unitsSold: "56.0000",
  unitMismatchLines: 0,
  window: { from: "2026-11-25", to: "2026-12-22" },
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
  daysOfCover: "2.5",
  askedButUnavailable: { events: 0, quantityRequested: 0 },
  velocityMayUnderstate: false,
  suggestedQuantity: "9.0000",
  trust: { state: "trusted", reason: null, salesLowerStock: true, lastCountedAt: null },
  ...over,
});
const fine = row({ sellableOnHand: "40.0000", daysOfCover: "20.0", suggestedQuantity: "0.0000" });
const slow = row({ coverState: "no_recent_sales", daysOfCover: null, suggestedQuantity: "0.0000" });
const unknown = (sellableOnHand: string | null) =>
  row({ coverState: "unknown", sellableOnHand, daysOfCover: null, suggestedQuantity: null });
/** As the server sends it: the recorded stock stays, the cover and the suggestion do not (RTV-61). */
const untrusted = (over: Partial<ReorderSuggestion> = {}) =>
  row({
    trust: { ...row().trust, state: "not_trusted", reason: "sales_do_not_lower_stock" },
    coverState: "unknown",
    daysOfCover: null,
    suggestedQuantity: null,
    ...over,
  });
const read = (rows: ReorderSuggestion[], nextCursor: string | null = null) => {
  const f = runoutFoundOf({ rows, nextCursor });
  if (!f) throw new Error("fixture");
  return f;
};
const readingsWith = (f: ReturnType<typeof read>): Readings => ({
  ...quiet,
  runout: lowReadingOf({ status: "ready", data: f }),
});

describe("what counts as running out soon", () => {
  test("short cover with a suggestion counts, and names its store", () => {
    const f = read([row(), row({ storeId: "s2", productId: "p2" }), fine]);
    expect(f.count).toEqual({ kind: "exact", count: 2 });
    expect(f.storeIds).toEqual(["s1", "s2"]);
  });

  test("an item already gone counts", () => {
    expect(read([row({ sellableOnHand: "0.0000", daysOfCover: "0.0" }), fine]).count).toEqual({
      kind: "exact",
      count: 1,
    });
  });

  test.each([
    ["incoming stock covers it", row({ suggestedQuantity: "0.0000" })],
    ["its store is inactive", row({ storeStatus: "inactive" })],
    [
      `it lasts ${RUNOUT_DAYS} days`,
      row({ daysOfCover: `${RUNOUT_DAYS}.0`, suggestedQuantity: "1.0000" }),
    ],
    ["it did not sell", slow],
  ])("not when %s", (_why, r) => {
    expect(read([r, fine]).count).toEqual({ kind: "none" });
  });
});

describe("how sure the number is", () => {
  test("a further page: exact past the limit, at least before it", () => {
    expect(read([row(), fine], "next").count).toEqual({ kind: "exact", count: 1 });
    expect(read([row(), row({ productId: "p2" })], "next").count).toEqual({
      kind: "atLeast",
      count: 2,
    });
  });

  test("nothing short past the limit is clear, however long the list; a page cut short is not", () => {
    expect(read([fine], "next")).toMatchObject({ count: { kind: "none" }, partial: false });
    const covered = row({ suggestedQuantity: "0.0000" });
    expect(read([covered], "next")).toMatchObject({ count: { kind: "unproven" }, partial: true });
    // An inactive store's row past the limit still proves that the page got there.
    expect(read([row(), { ...fine, storeStatus: "inactive" }], "next").count.kind).toBe("exact");
  });

  test("a figure that is not trusted is not counted, and never reads as fine (RTV-61)", () => {
    expect(read([untrusted(), fine])).toMatchObject({ count: { kind: "unproven" }, partial: true });
    const beside = read([untrusted({ storeId: "s2" }), row(), fine]);
    expect(beside.count).toEqual({ kind: "exact", count: 1 });
    expect(beside.storeIds).toEqual(["s1"]);
    expect(typesForStore("s2", owner, readingsWith(beside))).toMatchObject({ unsure: true });
  });

  test("it says nothing about where the page ends; a row without usable stock does", () => {
    expect(read([row(), untrusted()], "next").count).toEqual({ kind: "atLeast", count: 1 });
    expect(read([untrusted()], "next").partial).toBe(true);
    for (const past of [fine, slow, unknown(null), unknown("-3.0000")]) {
      expect(read([row(), untrusted(), past], "next").count).toEqual({ kind: "exact", count: 1 });
    }
  });

  test("an inactive store's unknown stock is not a row", () => {
    expect(read([fine, { ...unknown("-3.0000"), storeStatus: "inactive" }]).count.kind).toBe(
      "none",
    );
  });

  test("with a short item elsewhere, a store with unmeasured stock is never green", () => {
    const f = read([row(), { ...unknown("-3.0000"), storeId: "s2" }]);
    expect(f.count).toEqual({ kind: "exact", count: 1 });
    const other = typesForStore("s2", owner, readingsWith(f));
    expect(other).toMatchObject({ n: 0, unsure: true, none: false });
    expect(dotTone(other, true)).toBe("off");
  });

  test("nothing found is not clear while a listed item is unmeasured", () => {
    for (const bad of [
      unknown("-3.0000"),
      unknown(null),
      { ...slow, coveredDays: 0 },
      { ...slow, unitMismatchLines: 3 },
    ]) {
      const f = read([fine, bad]);
      expect(f.count.kind).toBe("unproven");
      const m = buildQueue(owner, readingsWith(f));
      expect(m.allClear).toBe(false);
      for (const locale of ["ar", "en"] as const) {
        const c = todayCopyFor(locale);
        expect(rowCopyOf(c, m.tiers[0].rows[0], null).title).toBe(c.unproven.runout?.title);
      }
    }
    expect(read([unknown("-3.0000")]).configured).toBe(true);
  });

  test("no stock record on the page is a setup state: no row, still all clear", () => {
    for (const cursor of [null, "next"]) {
      const r = readingsWith(read([unknown(null), unknown(null)], cursor));
      expect(r.runout.status).toBe("hidden");
      expect(buildQueue(owner, r).allClear).toBe(true);
    }
  });

  test("whatever was found, the page says it rests on recorded stock (RTV-40)", () => {
    for (const f of [read([row(), fine]), read([fine]), read([unknown("-3.0000")])]) {
      expect(buildQueue(owner, readingsWith(f)).stockJudged).toBe(true);
    }
    expect(buildQueue(owner, readingsWith(read([unknown(null)]))).stockJudged).toBe(false);
    expect(
      buildQueue({ role: "cashier", access: "specific" }, readingsWith(read([fine]))).stockJudged,
    ).toBe(false);
  });

  test("an empty list is clear; a malformed body is a failure", () => {
    expect(buildQueue(owner, readingsWith(read([]))).allClear).toBe(true);
    expect(runoutFoundOf({})).toBeUndefined();
  });
});

describe("the row", () => {
  test("is Worth a look for every role that may read it, and opens the same target", () => {
    const r = readingsWith(read([row(), fine]));
    for (const ctx of [owner, manager]) {
      const m = buildQueue(ctx, r);
      expect(m.tiers.map((g) => [g.tier, g.rows[0].def.id, g.rows[0].n])).toEqual([
        ["info", "runout", 1],
      ]);
    }
    expect(buildQueue({ role: "cashier", access: "specific" }, r).tiers).toEqual([]);
    expect(targetHref("runout", ["s1"], "")).toBe(`/next/stock/reorder?cover=${RUNOUT_DAYS}`);
  });
});

describe("ERPNext stock with no warehouse", () => {
  const panel = (status: string, noneMapped: boolean) =>
    ({
      status: "ready",
      data: {
        stores: [{ storeId: "s1", negativeItemCount: 0, snapshot: { status } }],
        truncated: false,
        noneMapped,
      },
    }) as unknown as PanelState<StockPanel>;

  test("no store mapped: no row. Otherwise an unmapped store is not proven", () => {
    expect(stockReadingOf(panel("no_warehouse_mapping", true), "all").status).toBe("hidden");
    // A member of some stores is served only those, so the others are not proven.
    expect(stockReadingOf(panel("no_warehouse_mapping", true), "specific").status).toBe("ready");
    expect(stockReadingOf(panel("no_warehouse_mapping", false), "all")).toMatchObject({
      status: "ready",
      count: { kind: "unproven" },
    });
  });
});
