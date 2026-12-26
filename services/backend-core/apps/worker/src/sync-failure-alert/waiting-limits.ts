/**
 * RTV-153 — every limit of the three "something is waiting" alerts, in one place.
 *
 * Retail Tower holds no opening hours, so the limits are long enough for an ordinary closure instead.
 */
const HOUR_MS = 60 * 60 * 1000;

export const WAITING_LIMITS = {
  /**
   * A till's oldest unsent sale was already this old at its LAST REPORT. Measured at the report, not now: a till
   * switched off at closing with a sale made minutes before stays quiet overnight.
   */
  unsentOldestMs: 2 * HOUR_MS,
  /** The unsent-sales email is sent only when the till still holds them this long after they were first seen. */
  unsentGraceMs: 30 * 60 * 1000,
  /** A till with unsent sales at its last report has not been in contact for this long (longer than one day off). */
  silentWithUnsentMs: 48 * HOUR_MS,
  /** A till with nothing known to be unsent has not been in contact for this long (longer than a two-day weekend). */
  silentMs: 72 * HOUR_MS,
  /** A silent till is only looked at when it made a sale within this long before its last contact. */
  recentSaleMs: 7 * 24 * HOUR_MS,
  /** A sale's time is the till's clock, the last contact is ours: a sale may be stamped this much after it. */
  tillClockSkewMs: 24 * 60 * 60 * 1000,
  /** A posting has waited this long for ERPNext. Time spent waiting for the opening balances does not count. */
  postingWaitMs: 4 * HOUR_MS,
  /** A condition that cleared and came back within this long keeps its window, so no second email is sent. */
  rearmAfterMs: 24 * HOUR_MS,
} as const;
