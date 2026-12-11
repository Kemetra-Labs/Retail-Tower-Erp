import { describe, expect, test } from "vitest";
import { dateWords } from "../../src/next/DateEcho";
import { copyFor } from "../../src/next/copy";
import { fmtQty } from "../../src/next/quantity";
import { todayCopyFor } from "../../src/next/today/copy";

describe("fmtQty (RT-1803)", () => {
  test.each([
    ["8.0000", "8"],
    ["-2.5000", "-2.5"],
    ["10.0250", "10.025"],
    ["0.0000", "0"],
    ["12", "12"],
    ["1.5", "1.5"],
    ["10.500", "10.5"],
    ["-0.000", "0"],
    ["abc", "abc"],
  ])("%s reads %s", (raw, shown) => expect(fmtQty(raw)).toBe(shown));
  test("null stays null", () => expect(fmtQty(null)).toBeNull());
});

describe("dateWords (RT-1803)", () => {
  test("a date reads day-first in words, in both languages, as written", () => {
    expect(dateWords("2026-12-11", "en")).toBe("Friday, 11 December 2026");
    expect(dateWords("2026-12-11", "ar")).toBe("الجمعة، 11 ديسمبر 2026");
  });
  test("a wall-clock time is kept as written, never shifted", () => {
    expect(dateWords("2026-12-11T23:30", "en")).toBe("Friday, 11 December 2026 23:30");
    expect(dateWords("2026-12-11T23:30:15", "en")).toBe("Friday, 11 December 2026 23:30");
  });
  test("an empty or partial value echoes nothing", () => {
    expect(dateWords("", "en")).toBeNull();
    expect(dateWords("2026-1", "ar")).toBeNull();
  });
  test("a date that is not on the calendar, or a year still being typed, echoes nothing", () => {
    expect(dateWords("2026-02-30", "en")).toBeNull();
    expect(dateWords("0026-12-11", "en")).toBeNull();
    expect(dateWords("2026-12-11T25:99", "en")).toBeNull();
    expect(dateWords("2026-12-11garbage", "en")).toBeNull();
  });
});

describe("one currency label (RT-1803, DESIGN.md UX-12)", () => {
  test("EGP is written EGP in both languages", () => {
    for (const locale of ["ar", "en"] as const) {
      expect(copyFor(locale).unitEgp).toBe("EGP");
      expect(todayCopyFor(locale).currency("EGP")).toBe("EGP");
    }
  });
});
