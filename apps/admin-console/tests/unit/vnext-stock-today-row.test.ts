import { targetHref } from "@/next/today/RecordPanel";
import {
  type Ctx,
  type Readings,
  SOURCES,
  type SourceId,
  buildQueue,
  readinessAudience,
} from "@/next/today/queue";
import { describe, expect, test } from "vitest";

/** RT-1733 AC3 (RT-1724 6.3): the Today "counts" row and the Stock retargets. */
const hidden = { status: "hidden" } as const;
function readings(over: Partial<Record<SourceId, Readings[SourceId]>> = {}): Readings {
  const base = Object.fromEntries(SOURCES.map((s) => [s.id, hidden])) as Record<
    SourceId,
    Readings[SourceId]
  >;
  return { ...base, ...over };
}
const exact = (count: number) =>
  ({ status: "ready", count: { kind: "exact", count }, storeIds: [] }) as const;
const none = { status: "ready", count: { kind: "none" }, storeIds: [] } as const;
const owner: Ctx = { role: "owner", access: "all" };

function rowOf(ctx: Ctx, r: Readings[SourceId]) {
  const m = buildQueue(ctx, readings({ counts: r }));
  return [...m.tiers.flatMap((t) => t.rows), ...m.others].find((x) => x.def.id === "counts");
}

describe("the counts row", () => {
  test("is Worth a look (info), in items, and exact", () => {
    const def = SOURCES.find((s) => s.id === "counts");
    expect(def?.tier).toBe("info");
    expect(def?.unit).toBe("items");
    const row = rowOf(owner, exact(3));
    expect(row?.n).toBe(3);
    expect(row?.plus).toBeFalsy();
  });
  test("an all-store tenant admin sees it", () => {
    expect(rowOf({ role: "tenant_admin", access: "all" }, exact(1))?.n).toBe(1);
  });
  test.each([
    ["a store-limited tenant admin", { role: "tenant_admin", access: "specific" }],
    ["a store-limited owner", { role: "owner", access: "specific" }],
    ["a store manager", { role: "store_manager", access: "all" }],
    ["a role with unknown access", { role: "owner", access: undefined }],
  ] as const)("is left out for %s, whatever the read says", (_n, ctx) => {
    expect(rowOf(ctx, exact(3))).toBeUndefined();
    expect(readinessAudience(ctx)).toBe(false);
  });
  test("is left out when the switch is on, readiness is met, or the read is refused (never zero)", () => {
    expect(rowOf(owner, hidden)).toBeUndefined();
    expect(rowOf(owner, none)).toBeUndefined();
  });
  test("a failed read is the ordinary error row with its request id and retry", () => {
    const retry = () => {};
    const row = rowOf(owner, { status: "error", requestId: "req-1", retry });
    expect(row?.state).toBe("error");
    expect(row?.requestId).toBe("req-1");
    expect(row?.retry).toBe(retry);
  });
});

describe("Today retargets into Stock", () => {
  test("stock differences open the Stock differences view, one store when exactly one is named", () => {
    expect(targetHref("stockdiff", [], "")).toBe("/next/stock/diff");
    expect(targetHref("stockdiff", ["s1", "s2"], "")).toBe("/next/stock/diff");
    expect(targetHref("stockdiff", ["s1"], "")).toBe("/next/stock/diff/s1");
  });
  test("low stock opens Low stock and counts opens Counts", () => {
    expect(targetHref("low", [], "")).toBe("/next/stock/low");
    expect(targetHref("counts", [], "")).toBe("/next/stock/counts");
  });
  test("RT-1742: unmatched barcodes open the Products workspace's Unmatched view", () => {
    expect(targetHref("unknown", [], "")).toBe("/next/products/unmatched");
    expect(targetHref("unknown", ["s1"], "")).toBe("/next/products/unmatched");
  });
  test("RT-1808: unposted sales open Books › Sync (rejected by ERPNext), never Repair", () => {
    expect(targetHref("posting", [], "")).toBe("/next/books/sync");
    expect(targetHref("posting", ["s1", "s2"], "")).toBe("/next/books/sync");
    expect(targetHref("posting", ["s1"], "")).toBe("/next/books/sync?store=s1");
  });
  test("RT-1785: refused sales open the Books Refused queue, with one store carried", () => {
    expect(targetHref("quarantine", [], "")).toBe("/next/books/refused");
    expect(targetHref("quarantine", ["s1"], "")).toBe("/next/books/refused?store=s1");
  });
  test("the other rows still open their current screens", () => {
    expect(targetHref("stale", [], "")).toBe("/stores");
  });
});
