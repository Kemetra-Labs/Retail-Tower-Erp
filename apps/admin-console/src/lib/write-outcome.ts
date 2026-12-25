/**
 * RT-1338: the small helpers every Console write classifier needs, shared by the brands and
 * offers screens. Pure; no client, no React. The server's words never show: callers pick a catalog
 * key from the status and the machine `error.code`, and show the request id as a support handle.
 */

import { type KeyedAttempt as HeldKey, reuseOrNewKey } from "@/lib/idempotency-key";

export { errorCodeOf, requestIdOf as errorRequestIdOf } from "@/lib/backend-envelope";

/** What every generated-client wrapper returns on a write: the HTTP status and the error body. */
export interface WrapperResult {
  status: number;
  error?: unknown;
}

/**
 * An answer that does not say whether a write was recorded: a server failure or a gateway page (it
 * may have come after the commit), a 408, a 425 (the first try with this key is still running), or
 * a success whose body was lost. The caller says "unknown" and keeps the key; it never says "not
 * recorded".
 */
export function isUnknownResult(status: number): boolean {
  return status >= 500 || status === 408 || status === 425 || (status >= 200 && status < 300);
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
