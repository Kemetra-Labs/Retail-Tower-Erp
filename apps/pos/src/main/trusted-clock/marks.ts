/**
 * RTV-20 B4a (spec 043 §4.1, §4.2) — what the trusted clock keeps across a restart, and the port
 * that keeps it. The sealed SQLite store arrives with B4's gated local migration (spec 043 §10.4).
 */

/** A stretch without a trusted anchor. `*WallMs` values are the till's own time, possibly forged. */
export interface UntrustedEpisode {
  /** Once `read` has returned it, never reused on this till: sale lines and incidents are matched by it. */
  readonly number: number;
  /** The trusted instant activation was frozen at when the episode began. */
  readonly trustedFloorMs: number;
  readonly fromWallMs: number;
  readonly maxWallMs: number;
  /** The largest step back seen, or 0. */
  readonly rolledBackByMs: number;
}

export interface ClockMarks {
  /** `hwm_trusted`: raised only from server-anchored time, never from the wall clock. */
  readonly trustedFloorMs: number | null;
  /** `wall_seen`: detects a rollback only; never used as a time. */
  readonly wallSeenMs: number | null;
  readonly lastEpisode: number;
  readonly episode: UntrustedEpisode | null;
}

export const EMPTY_MARKS: ClockMarks = {
  trustedFloorMs: null,
  wallSeenMs: null,
  lastEpisode: 0,
  episode: null,
};

/** Evidence of a wrong wall clock (`POST /api/pos/v1/pricing/clock-incidents`). */
export interface ClockIncident {
  readonly kind: 'ran_ahead' | 'rolled_back';
  readonly untrustedEpisode: number;
  readonly byMs: number;
  readonly trustedFloorMs: number;
  readonly fromWallMs: number;
  readonly anchoredAtMs: number;
}

export interface TrustedClockStore {
  /**
   * The saved marks, or null when there are none: never saved, or lost for good (a broken seal).
   * Throws when they cannot be read NOW (busy, not open yet); the clock then asks again.
   */
  load(): ClockMarks | null;
  /**
   * Save the marks and queue the incidents for upload, both or neither: the marks no longer hold
   * the episode an incident came from. Throws when nothing was saved.
   */
  save(marks: ClockMarks, incidents: readonly ClockIncident[]): void;
}

/** Keeps nothing across a restart. Enough for offers, which never use a time from before one. */
export const NO_CLOCK_STORE: TrustedClockStore = {
  load: () => null,
  save: () => undefined,
};
