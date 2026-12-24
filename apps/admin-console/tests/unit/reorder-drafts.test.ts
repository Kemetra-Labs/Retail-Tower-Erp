import { ramadanReminder, touchesRamadan } from "@/lib/ramadan";
import { countSeedFrom } from "@/next/stock/reorderDrafts";
import { describe, expect, test } from "vitest";

const at = (day: string) => Date.parse(`${day}T12:00:00Z`);

// Ramadan 1447 is about 18 February to 19 March 2026 (Umm al-Qura).
describe("Ramadan reminder (RTV-86)", () => {
  test("reads the calendar day by day", () => {
    expect(touchesRamadan(at("2026-02-01"), 10)).toBe(false);
    expect(touchesRamadan(at("2026-02-10"), 14)).toBe(true);
    expect(touchesRamadan(at("2026-03-01"), 1)).toBe(true);
    expect(touchesRamadan(at("2026-03-25"), 14)).toBe(false);
  });

  test("speaks only when one side holds Ramadan and the other does not", () => {
    expect(ramadanReminder("2026-01-10", 28, at("2026-02-15"), 14)).toBe("ahead");
    expect(ramadanReminder("2026-02-20", 28, at("2026-03-25"), 14)).toBe("after");
    expect(ramadanReminder("2026-02-20", 10, at("2026-03-02"), 7)).toBeNull();
    expect(ramadanReminder("2026-05-01", 28, at("2026-06-01"), 14)).toBeNull();
  });
});

describe("the product a count opens with", () => {
  test("anything else in the history state is ignored", () => {
    for (const state of [null, "x", {}, { panelData: 1 }, { panelData: { productId: "p" } }]) {
      expect(countSeedFrom(state)).toBeNull();
    }
  });
});
