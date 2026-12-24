/**
 * RTV-30 the write-off limit as the person chooses it. Pure. Three choices map to the contract's two
 * modes: "every" is `limit` with zero, "amount" is `limit` above zero, "none" is its own mode. No
 * limit value is written here other than the zero whose meaning is "every write-off".
 * Amounts are decimal strings and are never turned into numbers.
 */
import { normalizeDigits } from "@/lib/purchasingLogic";
import { trimTrailingZeros } from "@/lib/quantity";
import type {
  SetWriteOffLimitCommand,
  WriteOffLimitSetting,
  WriteOffLimitValue,
} from "@/lib/write-off-queries";

export type LimitChoice = "every" | "amount" | "none";

export interface LimitDraft {
  choice: LimitChoice;
  amount: string;
  reason: string;
}

export const LIMIT_REASON_MAX = 500;

/** The contract's amount: up to 15 digits and 4 decimals, no sign, no separators. */
const AMOUNT = /^[0-9]{1,15}(\.[0-9]{1,4})?$/;

/** "0500.5000" is "500.5": two spellings of one amount compare equal. */
export function canonicalAmount(raw: string): string {
  const [int, frac = ""] = raw.split(".");
  const whole = int.replace(/^0+(?=\d)/, "");
  const part = trimTrailingZeros(frac);
  return part === "" ? whole : `${whole}.${part}`;
}

export function choiceOf(value: WriteOffLimitValue): LimitChoice {
  if (value.mode === "none") return "none";
  return canonicalAmount(value.limitAmount ?? "0") === "0" ? "every" : "amount";
}

export function draftOf(value: WriteOffLimitValue): LimitDraft {
  const choice = choiceOf(value);
  const amount = choice === "amount" ? canonicalAmount(value.limitAmount ?? "") : "";
  return { choice, amount, reason: "" };
}

export interface LimitErrors {
  amount?: "required" | "invalid" | "zero";
  reason?: "required" | "tooLong";
}

function amountError(raw: string): LimitErrors["amount"] {
  const amount = normalizeDigits(raw);
  if (amount === "") return "required";
  if (!AMOUNT.test(amount)) return "invalid";
  // Zero has its own choice, so that "every write-off" is never picked by typing.
  return canonicalAmount(amount) === "0" ? "zero" : undefined;
}

export function validateLimit(draft: LimitDraft): LimitErrors {
  const errors: LimitErrors = {};
  if (draft.choice === "amount") {
    const amount = amountError(draft.amount);
    if (amount) errors.amount = amount;
  }
  const reason = draft.reason.trim();
  if (reason === "") errors.reason = "required";
  else if (reason.length > LIMIT_REASON_MAX) errors.reason = "tooLong";
  return errors;
}

/** The value a valid draft asks for. */
export function valueOfDraft(draft: LimitDraft): WriteOffLimitValue {
  if (draft.choice === "none") return { mode: "none", limitAmount: null };
  const amount = draft.choice === "every" ? "0" : canonicalAmount(normalizeDigits(draft.amount));
  return { mode: "limit", limitAmount: amount };
}

export function limitCommand(draft: LimitDraft): SetWriteOffLimitCommand {
  const reason = draft.reason.trim();
  const value = valueOfDraft(draft);
  return value.mode === "none"
    ? { mode: "none", reason }
    : { mode: "limit", limitAmount: value.limitAmount ?? "0", reason };
}

export function sameLimit(a: WriteOffLimitValue, b: WriteOffLimitValue): boolean {
  if (a.mode !== b.mode) return false;
  return (
    a.mode === "none" ||
    canonicalAmount(a.limitAmount ?? "") === canonicalAmount(b.limitAmount ?? "")
  );
}

/** The server saves nothing, not even the reason, when the saved choice is sent again. */
export function savesNothing(setting: WriteOffLimitSetting, draft: LimitDraft): boolean {
  return !setting.isDefault && sameLimit(setting, valueOfDraft(draft));
}

/** Somebody changed the setting between two reads. */
export function limitChanged(before: WriteOffLimitSetting, now: WriteOffLimitSetting): boolean {
  return !sameLimit(before, now) || before.changedAt !== now.changedAt;
}
