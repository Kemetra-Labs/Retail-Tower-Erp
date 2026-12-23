/**
 * RTV-20 B4a — the process's one trusted clock. Only the Offer Pack reads it today. When pricing
 * starts to use it (B4) it binds the sealed store (whose `load` throws until the database is open),
 * the OS resume event and the once-a-minute read.
 */
import { NO_CLOCK_STORE } from './marks.js';
import { TrustedClock } from './trusted-clock.js';

/** The monotonic clock of the process: never the wall clock, never adjusted by the OS. */
export const processMonotonicMs = (): number => performance.now();

export const trustedClock = new TrustedClock({
  monotonicMs: processMonotonicMs,
  wallMs: () => Date.now(),
  store: NO_CLOCK_STORE,
});
