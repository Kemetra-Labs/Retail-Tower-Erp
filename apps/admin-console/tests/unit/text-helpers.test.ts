import { plainName } from "@/components/ai-answer/answerRefs";
import { compareCodeUnits } from "@/lib/compare";
import { trimQuantity, trimTrailingZeros } from "@/lib/quantity";
import { describe, expect, test } from "vitest";

describe("compareCodeUnits", () => {
  test("orders by code unit, not by locale: capitals first, a prefix before the longer text", () => {
    expect(["b", "a10", "a", "B", "a2"].sort(compareCodeUnits)).toEqual([
      "B",
      "a",
      "a10",
      "a2",
      "b",
    ]);
    expect(compareCodeUnits("EGP", "EGP")).toBe(0);
  });
});

describe("decimal trimming", () => {
  test("trimTrailingZeros drops only the zeros at the end", () => {
    expect(trimTrailingZeros("000")).toBe("");
    expect(trimTrailingZeros("")).toBe("");
    expect(trimTrailingZeros("10500")).toBe("105");
  });

  test("trimQuantity trims a decimal and leaves anything else as it is", () => {
    expect(trimQuantity("10.500")).toBe("10.5");
    expect(trimQuantity("100.0")).toBe("100");
    expect(trimQuantity("-0.000")).toBe("-0");
    expect(trimQuantity("100")).toBe("100");
    expect(trimQuantity("")).toBe("");
  });
});

describe("plainName", () => {
  test("removes every bidirectional control character", () => {
    const controls = [
      0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068,
      0x2069,
    ];
    expect(plainName(String.fromCodePoint(...controls))).toBe("");
  });
});
