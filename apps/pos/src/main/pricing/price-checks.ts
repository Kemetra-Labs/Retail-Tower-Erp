/**
 * RTV-20 B4 — asks the pricing stream for a check outside its schedule (spec 043 §7.2, §7.3).
 *
 * The cart is wired before the stream exists, so both share the process's one `priceChecks`. While no
 * stream runs, a request does nothing, and the caller then finds the price list as old as it was.
 */
import { processMonotonicMs } from '../trusted-clock/runtime.js';

/** How long a scan under `online_only` waits for its check. */
const SCAN_CHECK_TIMEOUT_MS = 5_000;
/** Refused scans in a row must not turn into a request each. */
const BACKGROUND_GAP_MS = 30_000;

/** What the running stream offers. */
interface CheckStream {
  /** A check now, or the one already running. */
  checkNow(): Promise<void>;
  /** A check now. During one, another right after it. */
  requestTick(): Promise<void>;
}

export class PriceChecks {
  private stream: CheckStream | null = null;
  private lastBackgroundMs = -Infinity;

  constructor(private readonly monotonicMs: () => number) {}

  bind(stream: CheckStream | null): void {
    this.stream = stream;
  }

  /** Resolves when the check has ended, or after 5 s. Never rejects; the price list says how it went. */
  async now(): Promise<void> {
    if (this.stream === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, SCAN_CHECK_TIMEOUT_MS);
    });
    await Promise.race([this.stream.checkNow().catch(() => undefined), timeout]);
    clearTimeout(timer);
  }

  /** Ask for a check that nobody waits for. */
  soon(): void {
    const nowMs = this.monotonicMs();
    if (this.stream === null || nowMs - this.lastBackgroundMs < BACKGROUND_GAP_MS) return;
    this.lastBackgroundMs = nowMs;
    void this.stream.checkNow().catch(() => undefined);
  }

  /**
   * Something changed: the till is online again, or a person asked. A check that began before may still
   * fail, and the next one would then wait for the backoff, so another follows it.
   */
  afresh(): void {
    void this.stream?.requestTick().catch(() => undefined);
  }
}

export const priceChecks = new PriceChecks(processMonotonicMs);
