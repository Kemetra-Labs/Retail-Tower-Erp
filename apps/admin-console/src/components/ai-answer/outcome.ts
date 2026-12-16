/**
 * RT-1849: the outcome rules every Tier-0 Ask/Explain panel shares (extracted from the Manager Sales
 * panel, RT-1541, unchanged). A 200 body is one of `answer`, `refusal` and `unavailable`; anything
 * that is not the contract's shape is a load failure, never a crash or a guessed answer. A state
 * carries codes and data, never server prose.
 */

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

/** The states every Ask panel shares besides its own 400 handling. 404 is non-disclosing. */
export type SharedOutcome<A, R extends string> =
  | { kind: "answer"; answer: A }
  | { kind: "refusal"; code: R }
  | { kind: "unavailable"; code: UnavailableCode }
  | { kind: "denied" }
  | { kind: "session" }
  | { kind: "rate-limited" }
  | { kind: "error"; requestId?: string };

/** The six arrays every Tier-0 answer carries (the shared answer envelope). */
const ANSWER_ARRAYS = ["sources", "blocks", "citations", "notices", "declined", "gaps"] as const;

export function hasAnswerArrays(body: Record<string, unknown>): boolean {
  return ANSWER_ARRAYS.every((key) => Array.isArray(body[key]));
}

export type Body200<A, R extends string> =
  | { kind: "answer"; answer: A }
  | { kind: "refusal"; code: R }
  | { kind: "unavailable"; code: UnavailableCode }
  | { kind: "error" };

/** One 200 body to its state, given the skill's answer shape check and its refusal codes. */
export function outcomeOf200<A, R extends string>(
  body: unknown,
  isAnswer: (body: Record<string, unknown>) => boolean,
  refusals: readonly R[],
): Body200<A, R> {
  if (!isObject(body)) return { kind: "error" };
  if (body.kind === "answer" && isAnswer(body)) return { kind: "answer", answer: body as A };
  if (body.kind === "refusal" && refusals.includes(body.code as R)) {
    return { kind: "refusal", code: body.code as R };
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
