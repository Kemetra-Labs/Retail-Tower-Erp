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

/** A check now, or the one already running. */
type Check = () => Promise<void>;

export class PriceChecks {
  private check: Check | null = null;
  private lastBackgroundMs = -Infinity;

  constructor(private readonly monotonicMs: () => number) {}

  bind(check: Check | null): void {
    this.check = check;
  }

  /** Resolves when the check has ended, or after 5 s. Never rejects; the price list says how it went. */
  async now(): Promise<void> {
    if (this.check === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, SCAN_CHECK_TIMEOUT_MS);
    });
    await Promise.race([this.check().catch(() => undefined), timeout]);
    clearTimeout(timer);
  }

  /** Ask for a check that nobody waits for. */
  soon(): void {
    const nowMs = this.monotonicMs();
    if (this.check === null || nowMs - this.lastBackgroundMs < BACKGROUND_GAP_MS) return;
    this.lastBackgroundMs = nowMs;
    void this.check().catch(() => undefined);
  }
}

export const priceChecks = new PriceChecks(processMonotonicMs);
