// RT-455 / RT-1752 moved from `tracking/useTrackingWrites.ts`, which re-exports the timeout.

/**
 * How long a command may stay unanswered before the screen calls the outcome
 * unknown («لم يصل أي رد»), unlocks its drawer and offers a retry with the same
 * key (or, for release, the same idempotent release). The timeout also aborts
 * the request, so a retry never overlaps it; an abort does not prove the server
 * skipped the command, so the outcome stays unknown and the key stays held.
 */
export const WRITE_TIMEOUT_MS = 30_000;

class WriteTimedOut extends Error {}

export function withTimeout<T>(start: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new WriteTimedOut());
    }, ms);
  });
  return Promise.race([start(controller.signal), timeout]).finally(() => clearTimeout(timer));
}
