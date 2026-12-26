/**
 * RTV-20 B4a (spec 043 §4, POS-G4-1; owner decision D1) — the till's one trusted clock.
 *
 * Generalised from the Offer Pack server anchor (RT-1339). Time comes from Backend-Core: the
 * server time of an answer plus the time elapsed since on a MONOTONIC clock. The workstation wall
 * clock is never a source of trusted time; it only makes prices look older and detects problems.
 *
 * Offers and pricing share this clock and need opposite sides of the same reading:
 *  - an offer must end on time, so it counts from the request START (`elapsedSince`: never
 *    under-counted, at most one round trip early);
 *  - a scheduled price must never start early, so `read().lowerMs` counts from the RECEIPT.
 * Offers judge only their own last reading, exactly as before: the states below do not touch them.
 *
 * States:
 *  - `anchored`: a server reading in this process, and the wall clock has kept pace with it.
 *  - `unverified`: no reading since the process started or the OS resumed.
 *  - `suspect`: the wall clock went back, or moved against the monotonic clock with no OS resume.
 *    A caller must treat prices as stale in this state, whatever their age. A rollback stays
 *    `suspect` until the next reading, even across a restart or a sleep.
 *
 * D1 fail-safe: outside `anchored`, `lowerMs` is FROZEN at the last trusted instant. No scheduled
 * price starts and none is undone until the next reading, whatever the wall clock says.
 *
 * Each stretch outside `anchored` is one numbered episode, which survives restarts until the next
 * reading. That reading reports a wall clock that ran ahead or was rolled back during it.
 *
 * Nothing is handed out that a restart could contradict: `lowerMs` and the episode number are
 * always ones the store has accepted, and no trusted time exists until the stored marks are read.
 *
 * A server time that was once far ahead raises the floor for good, and every right answer after it is
 * refused as `replayed`. Only a manager can undo that (`acceptRefused`, `clock-repair.ts`).
 *
 * Injected clocks and store; never throws.
 */
import {
  EMPTY_MARKS,
  type ClockIncident,
  type ClockMarks,
  type TrustedClockStore,
  type UntrustedEpisode,
} from './marks.js';

/** A reading whose round trip took longer than this does not anchor the clock. */
export const ANCHOR_MAX_RTT_MS = 5_000;

/** How far the wall clock may drift from trusted time (the RT-530 future-dating tolerance). */
const CLOCK_DRIFT_BUDGET_MS = 120_000;

/** How far behind a mark the wall clock, or a server time, may be (the RT-113 rollback tolerance). */
const CLOCK_ROLLBACK_TOLERANCE_MS = 5 * 60 * 1_000;

export type ClockState = 'anchored' | 'unverified' | 'suspect';

/** One server time, with the till's clocks around the request that carried it. */
export interface ServerReading {
  readonly serverMs: number;
  readonly monoAtStartMs: number;
  readonly monoAtReceiptMs: number;
  readonly wallAtReceiptMs: number;
  /** The pricing check asked for it; only such an answer confirms a repair. */
  readonly fromPriceCheck?: boolean;
}

export interface Observation {
  readonly reading: ServerReading;
  /**
   * `slow`: the round trip was too long, or the OS slept during it. `replayed`: older than time
   * already trusted. `no_marks`: the stored marks cannot be read yet.
   */
  readonly outcome: 'anchored' | 'slow' | 'replayed' | 'no_marks';
}

export interface ClockSnapshot {
  readonly state: ClockState;
  /** Lower bound of now, for ACTIVATION. Never decreases, except when a manager repairs the clock. Null: no provable time, price nothing. */
  readonly lowerMs: number | null;
  /** Upper bound of now, for STALENESS: a wall clock set forward only makes prices look older. */
  readonly upperMs: number;
  /** The open episode; null while `anchored`, and while `lowerMs` is null (nothing can be priced). */
  readonly untrustedEpisode: number | null;
}

export interface TrustedClockDeps {
  /** A monotonic millisecond clock (`performance.now()`), never the wall clock. */
  readonly monotonicMs: () => number;
  readonly wallMs: () => number;
  readonly store: TrustedClockStore;
}

export class TrustedClock {
  private state: ClockState = 'unverified';
  private anchor: ServerReading | null = null;
  private resumedAtMonoMs = -Infinity;
  private marksLoaded = false;
  private marks: ClockMarks = EMPTY_MARKS;
  /** The marks as the store last accepted them. */
  private savedMarks: ClockMarks = EMPTY_MARKS;
  /** Incidents of a closed episode that no save has accepted yet. */
  private unsavedIncidents: readonly ClockIncident[] = [];
  private refusedReading: ServerReading | null = null;
  private repairCount = 0;

  constructor(private readonly deps: TrustedClockDeps) {}

  /**
   * Record a server time the caller has already validated. `monoAtStartMs` is the monotonic
   * reading taken before the request. The reading is always returned, for `elapsedSince`; it
   * anchors the clock only when it is quick and not older than time already trusted.
   */
  observe(serverMs: number, monoAtStartMs: number, fromPriceCheck = false): Observation {
    const reading: ServerReading = {
      serverMs,
      monoAtStartMs,
      monoAtReceiptMs: this.deps.monotonicMs(),
      wallAtReceiptMs: this.deps.wallMs(),
      fromPriceCheck,
    };
    if (!this.loadMarks()) return { reading, outcome: 'no_marks' };
    // First, so a wall clock that moved since the last look is caught before the anchor is replaced.
    this.advance(reading.wallAtReceiptMs, reading.monoAtReceiptMs);
    const outcome = this.judge(reading);
    if (outcome === 'anchored') this.anchorTo(reading);
    if (outcome !== 'slow') this.refusedReading = outcome === 'replayed' ? reading : null;
    // Either this answer or the anchor is wrong. Freeze: a server time that was once far ahead
    // must not keep activating prices early while every later answer is refused.
    if (outcome === 'replayed' && this.anchor !== null) this.dropAnchor(reading.wallAtReceiptMs);
    this.save();
    return { reading, outcome };
  }

  /**
   * The clock now. Every call seals the trusted floor, so the price a scan selects is never undone
   * by a restart. Call it at every scan, apply and sale, and once a minute.
   */
  read(): ClockSnapshot {
    const wallMs = this.deps.wallMs();
    if (this.loadMarks()) {
      this.advance(wallMs, this.deps.monotonicMs());
      this.save();
    }
    const upperMs = Math.max(this.marks.trustedFloorMs ?? wallMs, wallMs);
    const episode = this.marks.episode?.number ?? null;
    // An unsaved number could be used again after a restart, so nothing may be priced under it.
    if (episode !== null && episode !== this.savedMarks.episode?.number) {
      return { state: this.state, lowerMs: null, upperMs, untrustedEpisode: null };
    }
    return {
      state: this.state,
      lowerMs: this.savedMarks.trustedFloorMs,
      upperMs,
      untrustedEpisode: episode,
    };
  }

  /**
   * The OS resumed from sleep: whether the monotonic clock counted the sleep is unknown, so the
   * anchor is dropped, exactly as after a restart.
   */
  resumed(): void {
    this.resumedAtMonoMs = this.deps.monotonicMs();
    this.refusedReading = null;
    if (!this.loadMarks()) return;
    this.dropAnchor(this.deps.wallMs());
    this.save();
  }

  /** The last server time, while it is refused as older than time already trusted. */
  refused(): ServerReading | null {
    return this.refusedReading;
  }

  /** How often the floor went down. A time taken before the last repair must not be kept or reused. */
  get repairs(): number {
    return this.repairCount;
  }

  /**
   * Trust the refused reading instead of the floor: the one way the floor goes down. `atomically` runs the
   * save together with the caller's own writes; when it throws, nothing has changed, and the answer is false.
   */
  acceptRefused(reading: ServerReading, atomically: (save: () => void) => void): boolean {
    if (reading !== this.refusedReading) return false;
    const { state, anchor, marks, unsavedIncidents } = this;
    this.marks = { ...marks, trustedFloorMs: null };
    this.anchorTo(reading);
    try {
      atomically(() => {
        this.deps.store.save(this.marks, this.unsavedIncidents);
      });
    } catch {
      Object.assign(this, { state, anchor, marks, unsavedIncidents });
      return false;
    }
    this.savedMarks = this.marks;
    this.unsavedIncidents = [];
    this.refusedReading = null;
    this.repairCount += 1;
    return true;
  }

  /** Monotonic time since the request of this reading began. */
  elapsedSince(reading: ServerReading): number {
    return this.deps.monotonicMs() - reading.monoAtStartMs;
  }

  /** How far the wall clock has moved ahead of the monotonic clock since this reading arrived. */
  wallAheadSince(reading: ServerReading): number {
    return drift(reading, this.deps.wallMs(), this.deps.monotonicMs());
  }

  private judge(reading: ServerReading): Observation['outcome'] {
    const roundTripMs = reading.monoAtReceiptMs - reading.monoAtStartMs;
    if (!(roundTripMs >= 0 && roundTripMs <= ANCHOR_MAX_RTT_MS)) return 'slow';
    if (reading.monoAtStartMs < this.resumedAtMonoMs) return 'slow';
    const floorMs = this.marks.trustedFloorMs;
    if (floorMs !== null && reading.serverMs < floorMs - CLOCK_ROLLBACK_TOLERANCE_MS) {
      return 'replayed';
    }
    return 'anchored';
  }

  /** Bring the marks up to now: raise the floor while anchored, otherwise watch the wall clock. */
  private advance(wallMs: number, monoMs: number): void {
    if (this.anchor !== null) {
      this.raiseFloor(this.anchor.serverMs + Math.max(0, monoMs - this.anchor.monoAtReceiptMs));
      if (Math.abs(drift(this.anchor, wallMs, monoMs)) <= CLOCK_DRIFT_BUDGET_MS) {
        this.raiseWallSeen(wallMs);
        return;
      }
      this.anchor = null;
      this.state = 'suspect';
    }
    this.watchUntrusted(wallMs);
  }

  private dropAnchor(wallMs: number): void {
    this.anchor = null;
    this.state = 'unverified';
    this.watchUntrusted(wallMs);
  }

  private watchUntrusted(wallMs: number): void {
    const { trustedFloorMs, wallSeenMs, lastEpisode } = this.marks;
    const wentBackMs = wallSeenMs === null ? 0 : wallSeenMs - wallMs;
    const rolledBack = wentBackMs > CLOCK_ROLLBACK_TOLERANCE_MS;
    const behindFloor =
      trustedFloorMs !== null && wallMs < trustedFloorMs - CLOCK_ROLLBACK_TOLERANCE_MS;
    if (rolledBack || behindFloor || (this.marks.episode?.rolledBackByMs ?? 0) > 0) {
      this.state = 'suspect';
    }
    // With no trusted time there is nothing to price, so nothing an episode could be matched to.
    if (trustedFloorMs !== null) {
      const open: UntrustedEpisode = this.marks.episode ?? {
        number: lastEpisode + 1,
        trustedFloorMs,
        fromWallMs: wallMs,
        maxWallMs: wallMs,
        rolledBackByMs: 0,
      };
      this.marks = {
        ...this.marks,
        lastEpisode: open.number,
        episode: {
          ...open,
          maxWallMs: Math.max(open.maxWallMs, wallMs),
          rolledBackByMs: Math.max(open.rolledBackByMs, rolledBack ? wentBackMs : 0),
        },
      };
    }
    this.raiseWallSeen(wallMs);
  }

  private anchorTo(reading: ServerReading): void {
    const { episode, trustedFloorMs, lastEpisode } = this.marks;
    if (this.anchor === null) {
      if (episode !== null) {
        this.unsavedIncidents = [
          ...this.unsavedIncidents,
          ...incidentsOf(episode, reading.serverMs),
        ];
      }
      this.marks = {
        ...this.marks,
        episode: null,
        // The incident is reported now. Keeping a forged future reading as the mark would call every
        // later restart a rollback, until real time caught up with it.
        wallSeenMs: reading.wallAtReceiptMs,
        // With no marks (a first run, or lost ones) the count starts from server time, so a number
        // used before the loss is never used again: Backend-Core keeps one incident per number.
        lastEpisode:
          trustedFloorMs === null
            ? Math.max(lastEpisode, Math.floor(reading.serverMs / 1_000))
            : lastEpisode,
      };
    }
    this.anchor = reading;
    this.state = 'anchored';
    this.raiseFloor(reading.serverMs);
  }

  private raiseFloor(trustedMs: number): void {
    // Whole milliseconds, rounded down: the monotonic clock is fractional, and late is safe.
    const wholeMs = Math.floor(trustedMs);
    const trustedFloorMs = Math.max(this.marks.trustedFloorMs ?? wholeMs, wholeMs);
    this.marks = { ...this.marks, trustedFloorMs };
  }

  private raiseWallSeen(wallMs: number): void {
    this.marks = { ...this.marks, wallSeenMs: Math.max(this.marks.wallSeenMs ?? wallMs, wallMs) };
  }

  /**
   * Read the stored marks, once. Until that works nothing is saved, so a store that is only busy or
   * not open yet never has good marks replaced by empty ones.
   */
  private loadMarks(): boolean {
    if (this.marksLoaded) return true;
    try {
      this.marks = this.deps.store.load() ?? EMPTY_MARKS;
    } catch {
      return false;
    }
    this.savedMarks = this.marks;
    this.marksLoaded = true;
    return true;
  }

  /** A refused save is retried at the next call; until then `read` answers from the saved marks. */
  private save(): void {
    try {
      this.deps.store.save(this.marks, this.unsavedIncidents);
    } catch {
      return;
    }
    this.savedMarks = this.marks;
    this.unsavedIncidents = [];
  }
}

/** The change of the wall-minus-server offset since the reading arrived. */
function drift(reading: ServerReading, wallMs: number, monoMs: number): number {
  return wallMs - reading.wallAtReceiptMs - (monoMs - reading.monoAtReceiptMs);
}

function incidentsOf(episode: UntrustedEpisode, anchoredAtMs: number): ClockIncident[] {
  const common = {
    untrustedEpisode: episode.number,
    trustedFloorMs: episode.trustedFloorMs,
    fromWallMs: episode.fromWallMs,
    anchoredAtMs,
  };
  const incidents: ClockIncident[] = [];
  const aheadMs = episode.maxWallMs - anchoredAtMs;
  if (aheadMs > CLOCK_DRIFT_BUDGET_MS) {
    incidents.push({ kind: 'ran_ahead', byMs: aheadMs, ...common });
  }
  if (episode.rolledBackByMs > 0) {
    incidents.push({ kind: 'rolled_back', byMs: episode.rolledBackByMs, ...common });
  }
  return incidents;
}
