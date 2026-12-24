import type { WriteOffLimitSetting } from "@/lib/write-off-queries";
import {
  type LimitDraft,
  canonicalAmount,
  choiceOf,
  draftOf,
  limitChanged,
  limitCommand,
  savesNothing,
  validateLimit,
} from "@/stock-core/writeOffLimitLogic";
import { describe, expect, test } from "vitest";

/** RTV-30: the three choices of the write-off limit and what each sends. */
const draft = (over: Partial<LimitDraft> = {}): LimitDraft => ({
  choice: "amount",
  amount: "500",
  reason: "Because",
  ...over,
});
const setting = (over: Partial<WriteOffLimitSetting> = {}): WriteOffLimitSetting =>
  ({
    mode: "limit",
    limitAmount: "500.0000",
    isDefault: false,
    reason: "Before",
    changedAt: "2026-12-20T08:00:00Z",
    changedBy: null,
    ...over,
  }) as WriteOffLimitSetting;

describe("write-off limit logic", () => {
  test("a zero limit is 'every', above zero is 'amount', none is 'none'", () => {
    expect(choiceOf({ mode: "limit", limitAmount: "0.0000" })).toBe("every");
    expect(choiceOf({ mode: "limit", limitAmount: "0.5000" })).toBe("amount");
    expect(choiceOf({ mode: "none", limitAmount: null })).toBe("none");
    expect(draftOf(setting())).toEqual({ choice: "amount", amount: "500", reason: "" });
    expect(draftOf(setting({ limitAmount: "0.0000" })).amount).toBe("");
  });

  test("amounts compare by value, never as numbers", () => {
    expect(canonicalAmount("0500.5000")).toBe("500.5");
    expect(canonicalAmount("0.0000")).toBe("0");
    expect(canonicalAmount("999999999999999.9999")).toBe("999999999999999.9999");
  });

  test("each choice sends its own body, with the reason trimmed", () => {
    expect(limitCommand(draft({ choice: "every", amount: "900", reason: " x " }))).toEqual({
      mode: "limit",
      limitAmount: "0",
      reason: "x",
    });
    expect(limitCommand(draft({ amount: "١٥٠٫٥" }))).toEqual({
      mode: "limit",
      limitAmount: "150.5",
      reason: "Because",
    });
    expect(limitCommand(draft({ choice: "none", amount: "900" }))).toEqual({
      mode: "none",
      reason: "Because",
    });
  });

  test("zero is its own choice, never typed; other bad amounts and a missing reason stop", () => {
    expect(validateLimit(draft({ amount: "0" })).amount).toBe("zero");
    expect(validateLimit(draft({ amount: "0.0000" })).amount).toBe("zero");
    expect(validateLimit(draft({ amount: "" })).amount).toBe("required");
    for (const amount of ["-1", "1,000", "1.00001", "1234567890123456"]) {
      expect(validateLimit(draft({ amount })).amount).toBe("invalid");
    }
    expect(validateLimit(draft({ reason: "  " })).reason).toBe("required");
    expect(validateLimit(draft({ reason: "x".repeat(501) })).reason).toBe("tooLong");
    expect(validateLimit(draft({ choice: "every", amount: "" }))).toEqual({});
  });

  test("sending the saved rule again saves nothing, except while it was never chosen", () => {
    expect(savesNothing(setting(), draft())).toBe(true);
    expect(savesNothing(setting(), draft({ amount: "501" }))).toBe(false);
    const never = setting({ limitAmount: "0.0000", isDefault: true, changedAt: null });
    expect(savesNothing(never, draft({ choice: "every" }))).toBe(false);
  });

  test("a change between two reads is noticed, also back to the same amount", () => {
    expect(limitChanged(setting(), setting())).toBe(false);
    expect(limitChanged(setting(), setting({ limitAmount: "1.0000" }))).toBe(true);
    expect(limitChanged(setting(), setting({ changedAt: "2026-12-21T08:00:00Z" }))).toBe(true);
  });
});
