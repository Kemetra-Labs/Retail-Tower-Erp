import { booksCopyFor } from "@/next/books/copy";
import { Lead } from "@/next/today/Pulse";
import { todayCopyFor } from "@/next/today/copy";
import type { TodayFigures } from "@/next/today/figures";
import { rosterState, storeNameOf } from "@/next/today/format";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

/**
 * RT-1810 (UX journey council F3, F5, F6): the same fact reads the same, or says why it differs.
 */
afterEach(cleanup);

const S1 = "0190f000-0000-7000-8000-0000000000a1";
const GONE = "0190f000-0000-7000-8000-0000006c9733";

describe("Today: a zero-sales day is a known 0 (F6)", () => {
  const ready = (receipts: number | null): TodayFigures => ({
    state: "ready",
    date: "2026-12-12",
    referenceDate: "2026-12-05",
    lines: [],
    receipts,
    posting: null,
    trend: { currency: null, points: [] },
  });

  test.each(["ar", "en"] as const)("%s: 0 with a line, never —", (l) => {
    const c = todayCopyFor(l);
    render(<Lead c={c} locale={l} figures={ready(0)} />);
    expect(screen.getByText("0")).toBeTruthy();
    expect(screen.getByText(c.noSalesYet)).toBeTruthy();
    expect(screen.queryByText(c.noFigure)).toBeNull();
  });

  test("a day the read does not cover stays unknown", () => {
    const c = todayCopyFor("en");
    render(<Lead c={c} locale="en" figures={ready(null)} />);
    expect(screen.getByText(c.noFigure)).toBeTruthy();
  });
});

describe("Today: no UUID tail as a store name (F5, AC2)", () => {
  const c = todayCopyFor("en");
  const names = new Map([[S1, "Downtown"]]);

  test("a listed store reads its name; the scope's own store reads the scope name", () => {
    expect(storeNameOf(c, S1, names, "ready", null, null)).toBe("Downtown");
    expect(storeNameOf(c, GONE, new Map(), "loading", GONE, "Airport")).toBe("Airport");
  });

  test("a store the list does not name is said in words, never as its reference", () => {
    const n = storeNameOf(c, GONE, names, "ready", null, null);
    expect(n).toBe(`${c.unlistedStore} (1)`);
    expect(n).not.toMatch(/6c9733/);
  });

  test("two unnamed stores stay apart, each keeping its number", () => {
    const order = new Map<string, number>();
    const OTHER = "0190f000-0000-7000-8000-0000006c9734";
    const a = storeNameOf(c, GONE, names, "ready", null, null, order);
    const b = storeNameOf(c, OTHER, names, "ready", null, null, order);
    expect(a).not.toBe(b);
    expect(storeNameOf(c, GONE, names, "ready", null, null, order)).toBe(a);
  });

  test("before the list is read the name is —, not a reference", () => {
    expect(storeNameOf(c, GONE, names, "loading", null, null)).toBe(c.noFigure);
    expect(storeNameOf(c, GONE, names, "error", null, null)).toBe(c.noFigure);
  });
});

describe("Today: the full store list decides 'no longer listed'", () => {
  test("loading or a failed read is never ready", () => {
    expect(rosterState({ isLoading: true, result: undefined })).toBe("loading");
    expect(rosterState({ isLoading: false, result: undefined })).toBe("error");
    expect(rosterState({ isLoading: false, result: { kind: "forbidden" } })).toBe("error");
    expect(rosterState({ isLoading: false, result: { kind: "rows" } })).toBe("ready");
    // A failed refetch keeps the cached rows: still not ready.
    expect(rosterState({ isLoading: false, isError: true, result: { kind: "rows" } })).toBe(
      "error",
    );
    expect(rosterState({ isLoading: false, isError: false, result: { kind: "rows" } })).toBe(
      "ready",
    );
  });
});

describe("distinct terms (F3)", () => {
  test.each(["ar", "en"] as const)(
    "%s: Today's below-zero row never says reconciliation differences",
    (l) => {
      const t = todayCopyFor(l).source.stockdiff;
      expect(t.title).toMatch(l === "ar" ? /دون الصفر/ : /below zero/);
    },
  );

  test.each(["ar", "en"] as const)("%s: Books tiles name their windows", (l) => {
    const c = booksCopyFor(l);
    expect(c.tileRecon(234)).toMatch(
      l === "ar" ? /كل المطابقات في هذا النطاق/ : /all runs in this scope/,
    );
    expect(c.tilePosting(4)).toMatch(l === "ar" ? /كل التواريخ/ : /any date/);
    expect(c.runsNote).toMatch(l === "ar" ? /فحص آخر/ : /separate check/);
  });
});
