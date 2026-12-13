/**
 * The outbox drainer's dead-letter rule (RT-207), shared with a consumer that must signal its own dead-letter.
 * RT-1551: moved from `outbox/drainer.processor.ts` (the drainer imports it from here) so the ERP posting consumer
 * in `erp-sync` reads the same rule without importing `outbox` internals, which would close an `erp-sync -> outbox
 * -> observability -> erp-sync` module cycle. The rule itself is unchanged.
 */
import { MAX_ATTEMPTS } from "@data-pulse-2/db";

/**
 * A consumer throw on the claim whose (claim-incremented) `attempts` has reached `MAX_ATTEMPTS` dead-letters the
 * row instead of retrying it.
 */
export function isFinalOutboxAttempt(attempts: number): boolean {
  return attempts >= MAX_ATTEMPTS;
}
