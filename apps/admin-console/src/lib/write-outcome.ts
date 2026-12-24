/**
 * RT-1338: the small helpers every Console write classifier needs, shared by the brands and
 * offers screens. Pure; no client, no React. The server's words never show: callers pick a catalog
 * key from the status and the machine `error.code`, and show the request id as a support handle.
 */

import { errorBodyOf } from "@/lib/backend-envelope";
import { type KeyedAttempt as HeldKey, reuseOrNewKey } from "@/lib/idempotency-key";

export { errorCodeOf, requestIdOf as errorRequestIdOf } from "@/lib/backend-envelope";

/** What every generated-client wrapper returns on a write: the HTTP status and the error body. */
export interface WrapperResult {
  status: number;
  error?: unknown;
}

/**
 * One Idempotency-Key per intended action (the voucher-cancel pattern). A retry after a lost
 * answer, a 425, a 429 or a 5xx reuses the key and replays the stored answer; a terminal answer,
 * or a different body for the same slot, takes a new key (a same-key different-body call is 409
 * `idempotency_key_conflict`).
 */
export class KeyedAttempt {
  private current: HeldKey | undefined;

  /** The key for this body: the held one while the body is unchanged, else a fresh one. */
  keyFor(fingerprint: string): string {
    this.current = reuseOrNewKey(this.current, fingerprint);
    return this.current.key;
  }

  /** The action reached a terminal answer: the next one is a new action. */
  settle(): void {
    this.current = undefined;
  }
}

// --- RTV-137: answers that do not say whether the command was recorded ----------------

/**
 * Only a 4xx says the command was refused. A server failure, a timeout (408) or «the first try is
 * still running» (425) may follow a recorded command, so none of them may read as "not recorded".
 */
function isRefusalStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 425;
}

/** A write answer that is not a success: the server's refusal as sent, or an unknown result. */
export type UnrecordedOutcome =
  /** No answer, or one that does not say: whether it was recorded is unknown. */
  | { kind: "failed"; requestId?: string }
  | {
      kind: "rejected";
      status: number;
      /** The server's own words. */
      message?: string;
      code?: string;
      requestId?: string;
      retryAfter?: number;
    };

export function unrecordedOutcome(result: {
  status: number;
  error?: unknown;
  retryAfter?: number;
}): UnrecordedOutcome {
  const body = errorBodyOf(result.error);
  if (!isRefusalStatus(result.status)) return { kind: "failed", requestId: body?.request_id };
  return {
    kind: "rejected",
    status: result.status,
    message: body?.message,
    code: body?.code,
    requestId: body?.request_id,
    retryAfter: result.retryAfter,
  };
}

/** A sent command whose answer never confirmed it either way. */
export interface UnconfirmedTry {
  fingerprint: string;
  requestId?: string;
}

/** What a form says about its unconfirmed tries, against the details now on screen. */
export interface Unconfirmed {
  requestId?: string;
  /** An unconfirmed try carried other details than the ones on screen. */
  changed: boolean;
  /** The newest unconfirmed try is the one on screen: pressing again resends it. */
  current: boolean;
}

/** `tries` with this one added; a repeat of the same details moves to the end. */
export function addUnconfirmed(
  tries: readonly UnconfirmedTry[],
  input: unknown,
  requestId: string | undefined,
): UnconfirmedTry[] {
  const fingerprint = JSON.stringify(input);
  const before = tries.find((t) => t.fingerprint === fingerprint);
  return [
    ...tries.filter((t) => t !== before),
    { fingerprint, requestId: requestId ?? before?.requestId },
  ];
}

export function unconfirmedOf(
  tries: readonly UnconfirmedTry[],
  input: unknown,
): Unconfirmed | null {
  const newest = tries.at(-1);
  if (!newest) return null;
  const fingerprint = JSON.stringify(input);
  const other = tries.filter((t) => t.fingerprint !== fingerprint).at(-1);
  return {
    requestId: (other ?? newest).requestId,
    changed: other !== undefined,
    current: newest.fingerprint === fingerprint,
  };
}

/**
 * Which lines a form shows: «not known, press again» while the last try is the one on screen, and
 * «an earlier try may be recorded» whenever that line alone would not cover it.
 */
export function unknownLines(
  kind: "recorded" | "failed" | "rejected" | undefined,
  unconfirmed: Unconfirmed | null | undefined,
): { failed: boolean; earlier: Unconfirmed | null } {
  const failed = kind === "failed" && (unconfirmed?.current ?? true);
  const earlier = unconfirmed && (unconfirmed.changed || !failed) ? unconfirmed : null;
  return { failed, earlier };
}
