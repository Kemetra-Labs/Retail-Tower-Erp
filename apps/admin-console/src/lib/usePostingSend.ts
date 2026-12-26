/**
 * The one client write of `repairPosting`, for the sale detail's banner (RT-1072, RT-977 §5, §7)
 * and a refused purchase document (RTV-79).
 *
 *   - Sent only from the operator's confirmation; single-flight (a second
 *     click while one is in flight sends nothing).
 *   - One Idempotency-Key per confirmation. It is reused only to retry that
 *     same confirmation after a transport failure, a 5xx, a 429 or a 425
 *     (`retry`); a new confirmation (`confirm`) mints a new one.
 *   - A 425 (same key still running, undeclared in the contract) is waited out
 *     for its `Retry-After` and sent once more with the same key; a second 425
 *     reads as "not confirmed". No other answer is retried.
 *   - After any answer, `onAnswered` reads the posting again, so the screen
 *     shows its current state. The outcome lives here, so it stays on screen
 *     when the row that was sent is no longer refused.
 *   - The stored ERPNext reason is never sent anywhere: the body is `{}`, or the one choice
 *     "read the VAT category again" (RTV-135), which a retry repeats with its key.
 */
import {
  IDEMPOTENCY_IN_PROGRESS_STATUS,
  type PostingRepairResult,
  repairPosting,
} from "@/lib/erp-posting-repair-queries";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import {
  type PostingRepairOutcome,
  classifyPostingRepair,
  keepsPostingKey,
} from "@/lib/postingRepairOutcome";
import { useRef, useState } from "react";

export interface PostingSendState<S extends string> {
  /** What is being sent. */
  pending?: S;
  /** What the last answer was for, and the answer. */
  outcome?: { side: S; result: PostingRepairOutcome };
  /** A new confirmation for this handle: a new key. */
  confirm: (side: S, workItemRef: string, readVatTreatmentAgain?: boolean) => Promise<void>;
  /** Retries the last confirmation with its kept key (a not-confirmed answer only). */
  retry: () => Promise<void>;
  /** Whether `retry` would reuse a kept key. */
  canRetry: boolean;
  /** Clears the shown outcome (a new confirmation starts clean). */
  reset: () => void;
}

interface Attempt<S extends string> {
  side: S;
  workItemRef: string;
  key: string;
  readVatTreatmentAgain?: boolean;
}

/** Test seam: the wait before resending a 425 (ms). */
export const postingRepairTiming = {
  wait: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

async function sendOnce(attempt: Attempt<string>): Promise<PostingRepairResult> {
  try {
    const { workItemRef, key, readVatTreatmentAgain } = attempt;
    return await (readVatTreatmentAgain
      ? repairPosting(workItemRef, key, true)
      : repairPosting(workItemRef, key));
  } catch {
    // No response at all: the server may or may not have acted.
    return { status: 0 };
  }
}

/** One send, plus at most one resend of a 425 after its Retry-After. */
async function send(attempt: Attempt<string>): Promise<PostingRepairOutcome> {
  let result = await sendOnce(attempt);
  if (result.status === IDEMPOTENCY_IN_PROGRESS_STATUS) {
    await postingRepairTiming.wait((result.retryAfter ?? 0) * 1000);
    result = await sendOnce(attempt);
  }
  return classifyPostingRepair(result);
}

export function usePostingSend<S extends string>(onAnswered: () => void): PostingSendState<S> {
  const kept = useRef<Attempt<S> | undefined>(undefined);
  const busy = useRef(false);
  const [pending, setPending] = useState<S | undefined>(undefined);
  const [outcome, setOutcome] = useState<PostingSendState<S>["outcome"]>(undefined);
  const [canRetry, setCanRetry] = useState(false);

  const run = async (attempt: Attempt<S>) => {
    // A ref, not state: a second click before the re-render must not send twice.
    if (busy.current) return;
    busy.current = true;
    setPending(attempt.side);
    setOutcome(undefined);
    const result = await send(attempt);
    kept.current = keepsPostingKey(result) ? attempt : undefined;
    setCanRetry(kept.current !== undefined);
    setOutcome({ side: attempt.side, result });
    setPending(undefined);
    busy.current = false;
    onAnswered();
  };

  return {
    pending,
    outcome,
    canRetry,
    confirm: (side, workItemRef, readVatTreatmentAgain) =>
      run({ side, workItemRef, key: newIdempotencyKey(), readVatTreatmentAgain }),
    retry: async () => {
      if (kept.current) await run(kept.current);
    },
    reset: () => setOutcome(undefined),
  };
}
