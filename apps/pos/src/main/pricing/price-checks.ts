/**
 * RTV-20 B4 — asks the pricing stream for a check outside its schedule (spec 043 §7.2, §7.3).
 *
 * The cart is wired before the stream exists, so both share the process's one `priceChecks`. While no
 * stream runs, a request does nothing, and the caller then finds the price list as old as it was.
 */
import { processMonotonicMs } from '../trusted-clock/runtime.js';

/** How long a scan under `online_only` waits for its check. */
const SCAN_CHECK_TIMEOUT_MS = 5_000;
/**
 * How long a clock repair waits: a person asked, and a running download has to end first. A longer one
 * leaves the repair unconfirmed, and a second try works.
 */
const FRESH_CHECK_TIMEOUT_MS = 15_000;
/** Refused scans in a row must not turn into a request each. */
const BACKGROUND_GAP_MS = 30_000;

/** What the running stream offers. */
interface CheckStream {
  /** A check now, or the one already running. */
  checkNow(): Promise<void>;
  /** A check that begins after this call. */
  checkFresh(): Promise<void>;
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
    await this.within(this.stream?.checkNow(), SCAN_CHECK_TIMEOUT_MS);
  }

  /** As `now`, for an answer the server gives after this call; after 15 s at the latest. */
  async fresh(): Promise<void> {
    await this.within(this.stream?.checkFresh(), FRESH_CHECK_TIMEOUT_MS);
  }

  private async within(check: Promise<void> | undefined, timeoutMs: number): Promise<void> {
    if (check === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });
    await Promise.race([check.catch(() => undefined), timeout]);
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
