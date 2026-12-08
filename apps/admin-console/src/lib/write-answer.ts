/**
 * The answers every idempotent Console write shares, whatever its feature
 * (RT-1694 VAT setting, RT-1704 books cutover): the 404, the 401, the 425 and
 * 429 of a key still in flight or a spent budget, any other 4xx, and the
 * unknown outcome (no answer, a 5xx). Each feature classifies its own success
 * and its own refusals first, then falls back to `commonWriteAnswer`.
 */
export type CommonWriteAnswer =
  | { kind: "unavailable" }
  | { kind: "sessionExpired" }
  | { kind: "inProgress" }
  | { kind: "rateLimited"; retryAfter?: number }
  | { kind: "rejected"; status: number; code?: string; requestId?: string }
  | { kind: "failed" };

export function commonWriteAnswer(
  res: { status: number; retryAfter?: number },
  code: string | undefined,
  requestId: string | undefined,
): CommonWriteAnswer {
  if (res.status === 404) return { kind: "unavailable" };
  if (res.status === 401) return { kind: "sessionExpired" };
  if (res.status === 425) return { kind: "inProgress" };
  if (res.status === 429) return { kind: "rateLimited", retryAfter: res.retryAfter };
  if (res.status >= 400 && res.status < 500) {
    return { kind: "rejected", status: res.status, code, requestId };
  }
  // A 5xx, or a success without the contract's shape: the outcome is not known.
  return { kind: "failed" };
}

/**
 * Whether a retry of the same command must reuse its Idempotency-Key: the
 * first attempt may have landed (no answer, a 5xx), is still running (425),
 * or was not looked at (429), so the server replays instead of writing twice.
 */
export function keepsWriteKey(answer: { kind: string }): boolean {
  return answer.kind === "failed" || answer.kind === "inProgress" || answer.kind === "rateLimited";
}
