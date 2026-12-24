/**
 * RT-1849: the outcome rules every Tier-0 Ask/Explain panel shares (extracted from the Manager Sales
 * panel, RT-1541, unchanged). A 200 body is one of `answer`, `refusal` and `unavailable`; anything
 * that is not the contract's shape is a load failure, never a crash or a guessed answer. A state
 * carries codes and data, never server prose.
 */
import type { MessageKey } from "@/i18n";
import { type NamedPeriod, namedPeriodOf } from "@/lib/ask-follow-up";

/** The longest typed question the Shift & Cash and sync-doctor contracts accept. */
export const QUESTION_MAX = 500;

/** The RT-641 gateway reasons, the same closed set in every Tier-0 contract. */
export const UNAVAILABLE_CODES = [
  "feature_disabled_system",
  "tenant_inactive",
  "not_entitled",
  "trial_expired",
  "grace_read_only",
  "feature_disabled_tenant",
  "entitlement_unavailable",
  "quota_exhausted",
  "spend_cap_reached",
  "free_credit_exhausted",
  "evidence_unavailable",
] as const;

export type UnavailableCode = (typeof UNAVAILABLE_CODES)[number];

export interface RawResult {
  status: number;
  data?: unknown;
  error?: unknown;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The error envelope's code and request id, when the body has them. */
export function errorOf(error: unknown): { code?: string; requestId?: string } {
  const inner = isObject(error) ? error.error : undefined;
  if (!isObject(inner)) return {};
  return {
    code: typeof inner.code === "string" ? inner.code : undefined,
    requestId: typeof inner.request_id === "string" ? inner.request_id : undefined,
  };
}

/** The three bodies a 200 may carry. */
type Read<A, R extends string> =
  | { kind: "answer"; answer: A }
  /** `followUp`: the period the refused words named, when they named one and nothing else (RTV-114). */
  | { kind: "refusal"; code: R; followUp?: NamedPeriod }
  | { kind: "unavailable"; code: UnavailableCode };

/** The states every Ask panel shares besides its own 400 handling. 404 is non-disclosing. */
export type SharedOutcome<A, R extends string> =
  | Read<A, R>
  | { kind: "denied" }
  | { kind: "session" }
  | { kind: "rate-limited" }
  | { kind: "error"; requestId?: string };

/** The six arrays every Tier-0 answer carries (the shared answer envelope). */
const ANSWER_ARRAYS = ["sources", "blocks", "citations", "notices", "declined", "gaps"] as const;

export function hasAnswerArrays(body: Record<string, unknown>): boolean {
  return ANSWER_ARRAYS.every((key) => Array.isArray(body[key]));
}

export type Body200<A, R extends string> = Read<A, R> | { kind: "error" };

/** One 200 body to its state, given the skill's answer shape check and its refusal codes. */
export function outcomeOf200<A, R extends string>(
  body: unknown,
  isAnswer: (body: Record<string, unknown>) => boolean,
  refusals: readonly R[],
): Body200<A, R> {
  if (!isObject(body)) return { kind: "error" };
  if (body.kind === "answer" && isAnswer(body)) return { kind: "answer", answer: body as A };
  if (body.kind === "refusal" && refusals.includes(body.code as R)) {
    const followUp = namedPeriodOf(body.followUp);
    return { kind: "refusal", code: body.code as R, ...(followUp ? { followUp } : {}) };
  }
  if (body.kind === "unavailable" && UNAVAILABLE_CODES.includes(body.code as UnavailableCode)) {
    return { kind: "unavailable", code: body.code as UnavailableCode };
  }
  return { kind: "error" };
}

/**
 * Which copy an `unavailable` code gets (U-7, U-8, U-10). D-6: a tenant never sees plan, spend or
 * credit detail, so the spend and credit codes read as the plain "not available". The owner is the
 * only role told that the opt-out or the question limit is the cause.
 */
export type UnavailableCopy =
  | "system"
  | "optOutOwner"
  | "quotaOwner"
  | "generic"
  | "genericOwner"
  | "retry";

export function unavailableCopy(code: UnavailableCode, role: string): UnavailableCopy {
  const owner = role === "owner";
  switch (code) {
    case "feature_disabled_system":
      return "system";
    case "feature_disabled_tenant":
      return owner ? "optOutOwner" : "generic";
    case "quota_exhausted":
      return owner ? "quotaOwner" : "generic";
    case "evidence_unavailable":
    case "entitlement_unavailable":
      return "retry";
    default:
      return owner ? "genericOwner" : "generic";
  }
}

/** A panel's states: the shared ones plus its 400 (a request the server did not accept). */
export type PanelOutcome<A, R extends string> =
  | SharedOutcome<A, R>
  | { kind: "invalid"; requestId?: string };

/**
 * RT-1850: maps a response to one state, for exactly the statuses the Shift & Cash and sync-doctor
 * contracts document (extracted from the Shift & Cash panel, RT-1849, unchanged).
 */
export function classifyPanel<A, R extends string>(
  result: RawResult,
  refusals: readonly R[],
): PanelOutcome<A, R> {
  const error = errorOf(result.error);
  switch (result.status) {
    case 200:
      return outcomeOf200<A, R>(result.data, hasAnswerArrays, refusals);
    case 400:
      return { kind: "invalid", requestId: error.requestId };
    case 401:
      return { kind: "session" };
    case 404:
      return { kind: "denied" };
    case 429:
      return { kind: "rate-limited" };
    default:
      // 403 origin_rejected, 409, 425 in progress, 5xx and anything undocumented: retryable. The
      // panel never reuses a key, so a 425 is not expected; a retry is a new request with a new key.
      return { kind: "error", requestId: error.requestId };
  }
}

/** The copy of an `unavailable` code through a panel's keys, and whether it is a retryable failure. */
export function unavailableViewOf(
  keys: Readonly<Record<UnavailableCopy, MessageKey>>,
  code: UnavailableCode,
  role: string,
): { messageKey: MessageKey; retry: boolean } {
  const copy = unavailableCopy(code, role);
  return { messageKey: keys[copy], retry: copy === "retry" };
}
