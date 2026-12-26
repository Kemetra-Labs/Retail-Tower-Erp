/**
 * The rules brands (RT-1338) and categories (RTV-165) share: a name is trimmed at its ends and is 1
 * to 200 characters, and a create, rename or retire answer is sorted the same way. No React, no
 * fetch. Helpers return message keys, never copy (RT-399).
 */
import type { MessageKey } from "@/i18n";
import { type WrapperResult, errorCodeOf, errorRequestIdOf } from "@/lib/write-outcome";

/** The message namespace, which is also which list the words are about. */
export type NameNs = "brands" | "categories";

export const NAME_MAX = 200;

/** The name as it is sent: trimmed at the ends. */
export function normalizeName(raw: string): string {
  return raw.trim();
}

/** What the server would refuse with a 400, caught before the request. */
export function validateName(raw: string, ns: NameNs): MessageKey | undefined {
  const name = normalizeName(raw);
  if (name === "") return `${ns}.form.nameRequired` as MessageKey;
  return [...name].length > NAME_MAX ? (`${ns}.form.nameTooLong` as MessageKey) : undefined;
}

export type NameRefusal =
  /** 409 name conflict: the field is wrong, the context is fine. */
  | { kind: "nameTaken"; requestId?: string }
  /** 409 `stale_write`: it changed since it was read. */
  | { kind: "stale"; requestId?: string }
  /** 404 on a rename or retire: it is gone (or never was); the list must be read again. */
  | { kind: "gone"; requestId?: string }
  /** 409 `category_in_use`: products or offers still use it (retire only). */
  | { kind: "inUse"; requestId?: string }
  /** 425 and a 5xx: the write may have landed; retrying with the same key replays it. */
  | { kind: "uncertain"; messageKey: MessageKey; requestId?: string }
  | { kind: "failed"; messageKey: MessageKey; requestId?: string; throttled?: true };

export type NameWriteOutcome = { kind: "ok" } | NameRefusal;

export type NameOp = "create" | "rename" | "retire";

const CONFLICT_CODES: Record<NameNs, string> = {
  brands: "brand_name_conflict",
  categories: "category_name_conflict",
};

const FAILURE_WORDS: Record<number, string> = {
  400: "validation",
  401: "session",
  403: "forbidden",
  429: "rateLimited",
};

function conflictOf(code: unknown, ns: NameNs): "nameTaken" | "stale" | "inUse" | null {
  if (code === CONFLICT_CODES[ns]) return "nameTaken";
  if (code === "stale_write") return "stale";
  return code === "category_in_use" ? "inUse" : null;
}

/** Where a refused answer goes. A 5xx or no answer is uncertain: the key is kept. */
export function classifyNameRefusal(result: WrapperResult, op: NameOp, ns: NameNs): NameRefusal {
  const requestId = errorRequestIdOf(result.error);
  const key = (word: string) => `${ns}.write.error.${word}` as MessageKey;
  const conflict = result.status === 409 ? conflictOf(errorCodeOf(result.error), ns) : null;
  if (conflict) return { kind: conflict, requestId };
  // A rename or retire 404 is a row that is gone; a create 404 is the role's quiet refusal.
  if (result.status === 404) {
    return op === "create"
      ? { kind: "failed", messageKey: key("forbidden"), requestId }
      : { kind: "gone", requestId };
  }
  if (result.status === 425 || result.status >= 500) {
    return { kind: "uncertain", messageKey: key("uncertain"), requestId };
  }
  return {
    kind: "failed",
    messageKey: key(FAILURE_WORDS[result.status] ?? "generic"),
    requestId,
    // Throttled: nothing was decided, so an earlier create of this name may still have landed.
    ...(result.status === 429 ? { throttled: true as const } : {}),
  };
}
