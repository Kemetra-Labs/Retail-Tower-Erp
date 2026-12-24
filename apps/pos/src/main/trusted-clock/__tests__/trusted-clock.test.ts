/**
 * RTV-20 B4a (spec 043 §4 and the §12.2 "Clock" row; owner decision D1) — the shared trusted clock.
 *
 * The simulated till has a true time, a monotonic clock that a restart resets and a sleep may stop,
 * and a wall clock that anyone can set. `store` survives a restart; nothing else does.
 */
import { describe, expect, it } from 'vitest';
import type { ClockIncident, ClockMarks, TrustedClockStore } from '../marks.js';
import { ANCHOR_MAX_RTT_MS, TrustedClock, type Observation } from '../trusted-clock.js';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-12-23T20:00:00.000Z');

class MemoryClockStore implements TrustedClockStore {
  marks: ClockMarks | null = null;
  incidents: ClockIncident[] = [];
  failing = false;
  unreadable = false;

  load(): ClockMarks | null {
    if (this.unreadable) throw new Error('seal');
    return this.marks;
  }

  save(marks: ClockMarks, incidents: readonly ClockIncident[]): void {
    if (this.failing) throw new Error('disk');
    this.marks = marks;
    this.incidents.push(...incidents);
  }
}

class Till {
  readonly store = new MemoryClockStore();
  trueMs = T0;
  mono = 1_000;
  /** Wall clock minus true time. */
  wallOffset = 0;
  clock = this.boot();

  private boot(): TrustedClock {
    return new TrustedClock({
      monotonicMs: () => this.mono,
      wallMs: () => this.trueMs + this.wallOffset,
      store: this.store,
    });
  }

  pass(ms: number): this {
    this.trueMs += ms;
    this.mono += ms;
    return this;
  }

  /** The machine sleeps and the monotonic clock stops with it. */
  sleep(ms: number): this {
    this.trueMs += ms;
    return this;
  }

  restart(): this {
    this.mono = 5;
    this.clock = this.boot();
    return this;
  }

  /** A server answer stamped as it leaves the server, `returnMs` before it arrives. */
  online({ outMs = 50, returnMs = 50 } = {}): Observation {
    const start = this.mono;
    this.pass(outMs);
    const serverMs = this.trueMs;
    this.pass(returnMs);
    return this.clock.observe(serverMs, start);
  }
}

function anchoredTill(): Till {
  const till = new Till();
  expect(till.online().outcome).toBe('anchored');
  return till;
}

/** An online till that scanned at `frozenAt`, then lost its network and restarted. */
function restartedOffline(): { till: Till; frozenAt: number } {
  const till = anchoredTill();
  const frozenAt = till.pass(HOUR).clock.read().lowerMs;
  if (frozenAt === null) throw new Error('an anchored till has a trusted time');
  till.restart();
  return { till, frozenAt };
}

describe('anchored', () => {
  it('counts monotonic time from the receipt, so the lower bound is never early', () => {
    const till = new Till();
    till.online({ outMs: 1_000, returnMs: 2_000 });
    expect(till.clock.read()).toMatchObject({ state: 'anchored', untrustedEpisode: null });
    expect(till.clock.read().lowerMs).toBe(till.trueMs - 2_000);
    till.pass(HOUR);
    expect(till.clock.read().lowerMs).toBe(till.trueMs - 2_000);
  });

  it('counts an offer from the request start, so it never ends late', () => {
    const till = new Till();
    const { reading } = till.online({ outMs: 1_000, returnMs: 2_000 });
    till.pass(HOUR);
    expect(reading.serverMs + till.clock.elapsedSince(reading)).toBe(till.trueMs + 1_000);
  });

  it('refuses to anchor on a round trip over 5 s, but still returns the reading', () => {
    expect(new Till().online({ outMs: 0, returnMs: ANCHOR_MAX_RTT_MS }).outcome).toBe('anchored');
    const till = new Till();
    const slow = till.online({ outMs: 1, returnMs: ANCHOR_MAX_RTT_MS });
    expect(slow.outcome).toBe('slow');
    expect(slow.reading.serverMs).toBe(T0 + 1);
    expect(till.clock.read()).toMatchObject({ state: 'unverified', lowerMs: null });
  });

  it('freezes on a replayed server time, and never moves back for one slightly behind', () => {
    const till = anchoredTill().pass(HOUR);
    const before = till.clock.read().lowerMs ?? NaN;
    expect(till.clock.observe(before - 5 * MINUTE - 1, till.mono).outcome).toBe('replayed');
    expect(till.pass(MINUTE).clock.read()).toMatchObject({ state: 'unverified', lowerMs: before });
    expect(till.clock.observe(before - 5 * MINUTE, till.mono).outcome).toBe('anchored');
    expect(till.pass(MINUTE).clock.read().lowerMs).toBe(before);
  });

  it('one server time far ahead stops moving at the next correct answer', () => {
    const till = anchoredTill();
    till.clock.observe(till.trueMs + DAY, till.mono);
    expect(till.pass(MINUTE).online().outcome).toBe('replayed');
    const frozenAt = till.clock.read().lowerMs;
    expect(till.pass(3 * HOUR).clock.read().lowerMs).toBe(frozenAt);
  });

  it('keeps whole milliseconds, rounded down', () => {
    const till = anchoredTill();
    till.mono += 10.7;
    till.trueMs += 11;
    expect(till.clock.read().lowerMs).toBe(T0 + 50 + 10);
  });

  it('refuses a server time replayed after a restart', () => {
    const { till, frozenAt } = restartedOffline();
    expect(till.clock.observe(frozenAt - HOUR, till.mono).outcome).toBe('replayed');
    expect(till.clock.read()).toMatchObject({ state: 'unverified', lowerMs: frozenAt });
  });

  it.each([
    ['fast', HOUR],
    ['slow', -HOUR],
  ])('a steadily %s wall clock raises no incident over many polls', (_name, offset) => {
    const till = new Till();
    till.wallOffset = offset;
    till.online();
    for (let poll = 0; poll < 50; poll += 1) {
      till.pass(5 * MINUTE).online();
      expect(till.clock.read().state).toBe('anchored');
    }
    expect(till.store.incidents).toEqual([]);
  });

  it('staleness uses the wall clock when it is ahead', () => {
    const till = new Till();
    till.wallOffset = HOUR;
    till.online();
    expect(till.clock.read().upperMs).toBe(till.trueMs + HOUR);
    till.wallOffset = HOUR - MINUTE;
    expect(till.clock.read().upperMs).toBe(till.trueMs + HOUR - MINUTE);
  });
});

/** Spec 043 §12.2: {anchored, unverified, suspect} × what happens to the wall clock. */
describe('wall clock matrix', () => {
  const cases = [
    { name: 'correct', offset: 0, online: 'anchored', restarted: 'unverified' },
    { name: 'forward 1 h', offset: HOUR, online: 'suspect', restarted: 'unverified' },
    { name: 'forward 1 day', offset: DAY, online: 'suspect', restarted: 'unverified' },
    { name: 'back 10 min', offset: -10 * MINUTE, online: 'suspect', restarted: 'suspect' },
    { name: 'back 2 min', offset: -2 * MINUTE, online: 'anchored', restarted: 'unverified' },
  ] as const;

  it.each(cases)('while anchored, $name → $online', ({ offset, online }) => {
    const till = anchoredTill();
    till.wallOffset = offset;
    const { state, lowerMs } = till.clock.read();
    expect(state).toBe(online);
    till.pass(HOUR);
    const later = till.clock.read().lowerMs ?? NaN;
    expect(later - (lowerMs ?? NaN)).toBe(online === 'anchored' ? HOUR : 0);
  });

  it.each(cases)(
    'after an offline restart, $name → $restarted, frozen',
    ({ offset, restarted }) => {
      const { till, frozenAt } = restartedOffline();
      till.wallOffset = offset;
      expect(till.clock.read()).toMatchObject({ state: restarted, lowerMs: frozenAt });
      till.pass(3 * DAY);
      const snapshot = till.clock.read();
      expect(snapshot).toMatchObject({ state: restarted, lowerMs: frozenAt });
      expect(snapshot.upperMs).toBe(till.trueMs + offset);
    },
  );

  it.each(cases)('while suspect, $name → suspect, frozen until an anchor', ({ offset }) => {
    const till = anchoredTill();
    till.wallOffset = -HOUR;
    const frozenAt = till.clock.read().lowerMs;
    till.wallOffset = offset;
    till.pass(HOUR);
    expect(till.clock.read()).toMatchObject({ state: 'suspect', lowerMs: frozenAt });
    till.online();
    expect(till.clock.read()).toMatchObject({ state: 'anchored', untrustedEpisode: null });
    expect(till.clock.read().lowerMs).toBe(till.trueMs - 50);
  });

  it.each([
    ['anchored', 0, 'unverified'],
    ['unverified', 0, 'unverified'],
    ['suspect', -HOUR, 'suspect'],
  ] as const)('an 8 h sleep while %s, offline → frozen', (from, offset, after) => {
    const till = from === 'unverified' ? restartedOffline().till : anchoredTill();
    till.wallOffset = offset;
    const before = till.clock.read();
    expect(before.state).toBe(from);
    till.sleep(8 * HOUR);
    // Still behind what was seen before the sleep only if the rollback was larger than the sleep.
    if (offset !== 0) till.wallOffset -= 8 * HOUR;
    till.clock.resumed();
    expect(till.clock.read()).toMatchObject({ state: after, lowerMs: before.lowerMs });
    till.online();
    expect(till.clock.read().lowerMs).toBe(till.trueMs - 50);
  });

  it('a request that was in flight when the OS resumed does not anchor', () => {
    const till = anchoredTill();
    const start = till.mono;
    till.pass(SECOND).clock.resumed();
    expect(till.clock.observe(till.trueMs, start).outcome).toBe('slow');
  });

  it('a resume freezes at the last sealed instant, not at the old anchor moved on', () => {
    const till = anchoredTill();
    const sealed = till.clock.read().lowerMs;
    till.pass(HOUR).clock.resumed();
    expect(till.store.marks?.episode?.trustedFloorMs).toBe(sealed);
    expect(till.clock.read().lowerMs).toBe(sealed);
  });

  it('a rollback stays suspect across a restart, a sleep and a replay, until an anchor', () => {
    const { till, frozenAt } = restartedOffline();
    till.wallOffset = -HOUR;
    expect(till.clock.read().state).toBe('suspect');
    till.wallOffset = 0;
    till.pass(DAY).restart();
    expect(till.clock.read().state).toBe('suspect');
    till.clock.resumed();
    expect(till.clock.read().state).toBe('suspect');
    expect(till.clock.observe(frozenAt - HOUR, till.mono).outcome).toBe('replayed');
    expect(till.clock.read().state).toBe('suspect');
    till.online();
    expect(till.clock.read().state).toBe('anchored');
  });

  it('a replay does not lift a suspect caused by drift alone', () => {
    const till = anchoredTill();
    till.wallOffset = HOUR;
    expect(till.clock.read().state).toBe('suspect');
    expect(till.clock.observe(T0 - HOUR, till.mono).outcome).toBe('replayed');
    expect(till.clock.read().state).toBe('suspect');
  });

  it.each([
    [2 * MINUTE, 'anchored'],
    [2 * MINUTE + 1, 'suspect'],
    [-2 * MINUTE, 'anchored'],
    [-2 * MINUTE - 1, 'suspect'],
  ] as const)('drift budget: %i ms while anchored → %s', (offset, state) => {
    const till = anchoredTill();
    till.wallOffset = offset;
    expect(till.clock.read().state).toBe(state);
  });

  it.each([
    [-5 * MINUTE, 'unverified'],
    [-5 * MINUTE - 1, 'suspect'],
  ] as const)('rollback tolerance: %i ms after a restart → %s', (offset, state) => {
    const { till } = restartedOffline();
    till.wallOffset = offset;
    expect(till.clock.read().state).toBe(state);
  });

  it('a wall clock behind trusted time is suspect, but steady slowness is no rollback', () => {
    const till = new Till();
    till.wallOffset = -10 * MINUTE;
    till.online();
    expect(till.restart().clock.read().state).toBe('suspect');
    till.online();
    expect(till.store.incidents).toEqual([]);
  });

  it('a read that runs before the resume event does not leave a slept till suspect', () => {
    const till = anchoredTill().sleep(8 * HOUR);
    expect(till.clock.read().state).toBe('suspect');
    till.clock.resumed();
    expect(till.clock.read().state).toBe('unverified');
    till.online();
    expect(till.store.incidents).toEqual([]);
  });
});

describe('marks', () => {
  it('seals the floor at every read, so a restart never undoes a price a scan used', () => {
    const till = anchoredTill();
    const used = till.pass(37 * SECOND).clock.read().lowerMs;
    expect(till.restart().clock.read().lowerMs).toBe(used);
  });

  it('never lets the lower bound pass what was sealed, and catches up when saving works', () => {
    const till = new Till();
    till.wallOffset = -HOUR;
    till.online();
    const sealed = till.clock.read().lowerMs;
    till.store.failing = true;
    expect(till.pass(2 * HOUR).clock.read()).toMatchObject({ state: 'anchored', lowerMs: sealed });
    // The age is not understated: this process still knows the later trusted time.
    expect(till.clock.read().upperMs).toBe(till.trueMs - 50);
    till.store.failing = false;
    expect(till.clock.read().lowerMs).toBe(till.trueMs - 50);
  });

  it('prices nothing under an episode number that was never saved', () => {
    const till = anchoredTill();
    till.store.failing = true;
    till.wallOffset = HOUR;
    expect(till.clock.read()).toMatchObject({
      state: 'suspect',
      lowerMs: null,
      untrustedEpisode: null,
    });
    till.store.failing = false;
    const { lowerMs, untrustedEpisode } = till.clock.read();
    expect(lowerMs).toBe(till.trueMs - 50);
    expect(untrustedEpisode).toBe(till.store.marks?.episode?.number);
  });

  it('has no trusted time on a first run, whatever the wall clock says', () => {
    const till = new Till();
    expect(till.clock.read()).toEqual({
      state: 'unverified',
      lowerMs: null,
      upperMs: T0,
      untrustedEpisode: null,
    });
    till.wallOffset = -HOUR;
    expect(till.clock.read()).toMatchObject({ state: 'suspect', lowerMs: null });
  });

  it('prices nothing under a new unsaved number while the last saved one is still stored', () => {
    const { till } = restartedOffline();
    till.clock.read();
    till.store.failing = true;
    till.online();
    till.wallOffset = HOUR;
    expect(till.clock.read()).toMatchObject({ lowerMs: null, untrustedEpisode: null });
  });

  it('answers from the stored floor when the first save after a restart fails', () => {
    const { till, frozenAt } = restartedOffline();
    till.clock.read();
    till.restart();
    till.store.failing = true;
    expect(till.clock.read()).toMatchObject({ state: 'unverified', lowerMs: frozenAt });
  });

  it('a resume counts even while the marks cannot be read', () => {
    const { till } = restartedOffline();
    till.store.unreadable = true;
    const start = till.mono;
    till.pass(SECOND).clock.resumed();
    till.store.unreadable = false;
    expect(till.clock.observe(till.trueMs, start).outcome).toBe('slow');
  });

  it('marks that cannot be read now are kept, and used once they can be', () => {
    const { till, frozenAt } = restartedOffline();
    till.wallOffset = DAY;
    const { untrustedEpisode } = till.clock.read();
    const saved = till.store.marks;
    till.store.unreadable = true;
    till.restart();
    expect(till.clock.read()).toMatchObject({ lowerMs: null, untrustedEpisode: null });
    till.clock.resumed();
    expect(till.online().outcome).toBe('no_marks');
    expect(till.store.marks).toBe(saved);
    till.store.unreadable = false;
    expect(till.clock.read()).toMatchObject({ lowerMs: frozenAt, untrustedEpisode });
    till.online();
    expect(till.store.incidents).toMatchObject([{ kind: 'ran_ahead', untrustedEpisode }]);
  });

  it('lost marks give no trusted time, and never reuse an episode number', () => {
    const { till } = restartedOffline();
    const used = till.clock.read().untrustedEpisode ?? NaN;
    till.store.marks = null;
    till.pass(HOUR).restart();
    expect(till.clock.read()).toMatchObject({ lowerMs: null, untrustedEpisode: null });
    till.online();
    expect(till.restart().clock.read().untrustedEpisode).toBeGreaterThan(used);
  });
});

describe('episodes and incidents', () => {
  it('forward 1 day over an offline restart: frozen, then a ran_ahead incident', () => {
    const { till, frozenAt } = restartedOffline();
    till.wallOffset = DAY;
    const fromWallMs = till.trueMs + DAY;
    const { untrustedEpisode } = till.clock.read();
    expect(untrustedEpisode).toBeGreaterThan(0);
    till.pass(HOUR).online();
    expect(till.clock.read()).toMatchObject({ state: 'anchored', lowerMs: till.trueMs - 50 });
    expect(till.store.incidents).toEqual([
      {
        kind: 'ran_ahead',
        untrustedEpisode,
        byMs: DAY + 50,
        trustedFloorMs: frozenAt,
        fromWallMs,
        anchoredAtMs: till.trueMs - 50,
      },
    ]);
  });

  it('set forward, then back: one episode with both incidents', () => {
    const { till } = restartedOffline();
    till.wallOffset = DAY;
    const { untrustedEpisode } = till.clock.read();
    till.wallOffset = 0;
    expect(till.clock.read()).toMatchObject({ state: 'suspect', untrustedEpisode });
    till.online();
    expect(till.store.incidents).toMatchObject([
      { kind: 'ran_ahead', untrustedEpisode },
      { kind: 'rolled_back', untrustedEpisode, byMs: DAY },
    ]);
  });

  it('two restarts in one stretch stay in one episode and keep its evidence', () => {
    const { till, frozenAt } = restartedOffline();
    till.wallOffset = DAY;
    const { untrustedEpisode } = till.clock.read();
    till.wallOffset = 0;
    till.restart();
    expect(till.clock.read()).toMatchObject({ untrustedEpisode, lowerMs: frozenAt });
    till.online();
    expect(till.store.incidents.map((i) => i.kind)).toEqual(['ran_ahead', 'rolled_back']);
    expect(till.store.incidents[0]?.byMs).toBe(DAY - 50);
  });

  it('a new stretch gets the next number, and a corrected clock is not a rollback again', () => {
    const { till } = restartedOffline();
    till.wallOffset = DAY;
    const first = till.clock.read().untrustedEpisode ?? NaN;
    till.wallOffset = 0;
    till.online();
    const reported = till.store.incidents.length;
    expect(till.restart().clock.read()).toMatchObject({
      state: 'unverified',
      untrustedEpisode: first + 1,
    });
    till.online();
    expect(till.store.incidents).toHaveLength(reported);
  });

  it("the episode's floor is the last anchored time, not an older seal", () => {
    const till = anchoredTill().pass(MINUTE);
    till.wallOffset = HOUR;
    const { lowerMs } = till.clock.read();
    expect(lowerMs).toBe(till.trueMs - 50);
    till.online();
    expect(till.store.incidents).toMatchObject([{ trustedFloorMs: lowerMs }]);
  });

  it('a rollback is measured from the latest wall time seen while anchored', () => {
    const till = anchoredTill();
    till.pass(HOUR).clock.read();
    till.wallOffset = -10 * MINUTE;
    till.restart().clock.read();
    till.online();
    expect(till.store.incidents).toMatchObject([{ kind: 'rolled_back', byMs: 10 * MINUTE }]);
  });

  it.each([
    [2 * MINUTE - 50, 0],
    [2 * MINUTE - 49, 1],
  ])('ran_ahead needs more than the 120 s budget: %i ms → %i', (offset, count) => {
    const { till } = restartedOffline();
    till.wallOffset = offset;
    till.online();
    expect(till.store.incidents).toHaveLength(count);
  });

  it('a wall clock moved between two polls is caught by the second one', () => {
    const till = anchoredTill().pass(MINUTE);
    till.wallOffset = HOUR;
    till.online();
    expect(till.clock.read().state).toBe('anchored');
    expect(till.store.incidents).toMatchObject([{ kind: 'ran_ahead', byMs: HOUR + 50 }]);
  });

  it('an ordinary offline restart raises no incident', () => {
    const { till } = restartedOffline();
    till.pass(10 * HOUR).clock.read();
    till.online();
    expect(till.store.incidents).toEqual([]);
  });

  it('keeps the incidents of two episodes that both closed while saves failed', () => {
    const till = anchoredTill();
    till.store.failing = true;
    till.wallOffset = HOUR;
    till.online();
    till.wallOffset = 3 * HOUR;
    till.online();
    till.store.failing = false;
    till.clock.read();
    expect(till.store.incidents.map((i) => i.byMs)).toEqual([HOUR + 50, 3 * HOUR + 50]);
  });

  it('an incident is queued exactly once, by the first save that works', () => {
    const { till } = restartedOffline();
    till.wallOffset = DAY;
    till.clock.read();
    till.store.failing = true;
    till.online();
    expect(till.store.incidents).toEqual([]);
    expect(till.store.marks?.episode).not.toBeNull();
    till.store.failing = false;
    till.clock.read();
    till.clock.read();
    expect(till.store.incidents).toHaveLength(1);
  });
});

describe('a wrong server time from far ahead', () => {
  const direct = (save: () => void): void => {
    save();
  };
  /** One answer from three days ahead, then the server is right again. */
  function pushedAhead(): Till {
    const till = anchoredTill();
    const start = till.mono;
    till.pass(100);
    expect(till.clock.observe(till.trueMs + 3 * DAY, start).outcome).toBe('anchored');
    expect(till.clock.refused()).toBeNull();
    till.pass(MINUTE);
    return till;
  }

  it('refuses every right answer, also after a restart, until a manager accepts one', () => {
    const till = pushedAhead();
    expect(till.online().outcome).toBe('replayed');
    expect(till.restart().clock.refused()).toBeNull();
    const { outcome, reading } = till.online();
    expect(outcome).toBe('replayed');
    const episode = till.clock.read().untrustedEpisode ?? 0;

    expect(till.clock.acceptRefused(reading, direct)).toBe(true);
    expect(till.clock.refused()).toBeNull();
    expect(till.clock.read()).toMatchObject({ state: 'anchored', untrustedEpisode: null });
    expect(Math.abs((till.clock.read().lowerMs ?? 0) - till.trueMs)).toBeLessThan(SECOND);
    expect(till.online().outcome).toBe('anchored');
    expect(till.restart().clock.read().untrustedEpisode).toBeGreaterThan(episode);
  });

  it('keeps an episode number above every number used, and reports the episode it closes', () => {
    const till = pushedAhead();
    till.wallOffset = 4 * DAY;
    till.online();
    const used = till.clock.read().untrustedEpisode;
    const { reading } = till.online();
    expect(till.clock.acceptRefused(reading, direct)).toBe(true);
    expect(till.store.incidents).toEqual([
      expect.objectContaining({ kind: 'ran_ahead', untrustedEpisode: used }),
    ]);
    expect(till.store.marks?.lastEpisode).toBeGreaterThanOrEqual(used ?? Infinity);
  });

  it('counts on from the first number when the first answer ever was the wrong one', () => {
    const till = new Till();
    till.clock.observe(T0 + 3 * DAY, till.mono);
    till.pass(MINUTE).online();
    const used = till.clock.read().untrustedEpisode ?? Infinity;
    expect(till.clock.acceptRefused(till.online().reading, direct)).toBe(true);
    expect(till.store.marks?.lastEpisode).toBeGreaterThanOrEqual(used);
  });

  it('keeps the refused answer over a slow one, but not over a sleep', () => {
    const till = pushedAhead();
    const { reading } = till.online();
    till.online({ outMs: ANCHOR_MAX_RTT_MS + 1 });
    expect(till.clock.refused()).toBe(reading);
    till.sleep(MINUTE).clock.resumed();
    expect(till.clock.refused()).toBeNull();
    expect(till.clock.acceptRefused(reading, direct)).toBe(false);
  });

  it('accepts nothing but the last refused answer', () => {
    const till = pushedAhead();
    const old = till.online().reading;
    const last = till.online().reading;
    expect(till.clock.acceptRefused(old, direct)).toBe(false);
    expect(till.clock.acceptRefused(last, direct)).toBe(true);
    expect(till.clock.acceptRefused(last, direct)).toBe(false);
  });

  it('changes nothing when the save, or what goes with it, fails', () => {
    const till = pushedAhead();
    till.wallOffset = 4 * DAY;
    const { reading } = till.online();
    const before = till.clock.read();
    till.store.failing = true;
    expect(till.clock.acceptRefused(reading, direct)).toBe(false);
    till.store.failing = false;
    const refuse = (save: () => void): void => {
      const { marks, incidents } = till.store;
      till.store.incidents = [...incidents];
      save();
      Object.assign(till.store, { marks, incidents });
      throw new Error('commit');
    };
    expect(till.clock.acceptRefused(reading, refuse)).toBe(false);
    expect(till.clock.read()).toEqual(before);
    expect(till.clock.refused()).toBe(reading);
    expect(till.clock.acceptRefused(reading, direct)).toBe(true);
    expect(till.store.incidents).toHaveLength(1);
  });
});
