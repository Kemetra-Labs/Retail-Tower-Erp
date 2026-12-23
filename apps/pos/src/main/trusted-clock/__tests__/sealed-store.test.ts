/**
 * RTV-20 B4 (spec 043 §4.2, §10.4 and the §12.2 "Clock" row) — the sealed marks and the incident
 * queue on the migrated till database, alone and under the real clock across restarts.
 */
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleFor } from '../../catalogue/__tests__/__helpers__/catalogue-fixture.js';
import {
  cloneMigratedDb,
  initMigratedDbTemplate,
} from '../../db/__tests__/__helpers__/migrated-db.js';
import { aeadSafeStorage } from '../../operator/__tests__/__helpers__/offline-grant-fixture.js';
import type { ClockIncident, ClockMarks, TrustedClockStore } from '../marks.js';
import { createSealedClockStore } from '../sealed-store.js';
import { TrustedClock } from '../trusted-clock.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const T0 = Date.parse('2026-12-23T20:00:00.000Z');

const MARKS: ClockMarks = {
  trustedFloorMs: T0,
  wallSeenMs: T0 + 5,
  lastEpisode: 9,
  episode: {
    number: 9,
    trustedFloorMs: T0,
    fromWallMs: T0 + 1,
    maxWallMs: T0 + 5,
    rolledBackByMs: 0,
  },
};
const NO_FLOOR: ClockMarks = {
  trustedFloorMs: null,
  wallSeenMs: T0,
  lastEpisode: 0,
  episode: null,
};
const INCIDENT: ClockIncident = {
  kind: 'ran_ahead',
  untrustedEpisode: 9,
  byMs: 1_000,
  trustedFloorMs: T0,
  fromWallMs: T0 + 1,
  anchoredAtMs: T0 + 2,
};

let db: SqlJsDatabase;
let seal: ReturnType<typeof aeadSafeStorage>;
let sealAvailable: boolean;
const warn = vi.fn();

function openStore(): TrustedClockStore {
  return createSealedClockStore({
    db: handleFor(db),
    safeStorage: { ...seal, isEncryptionAvailable: () => sealAvailable },
    now: () => new Date(T0),
    logger: { warn },
  });
}

function pair(pairedAt: number): void {
  db.run('DELETE FROM terminal_assignment');
  db.run(
    `INSERT INTO terminal_assignment (id, tenant_id, branch_id, terminal_id, terminal_label, paired_at)
     VALUES (1, 't', 'b', 'term', 'Till 1', ?)`,
    [pairedAt],
  );
}

const rowsOf = (sql: string): unknown[][] => db.exec(sql)[0]?.values ?? [];
const incidents = (): unknown[][] =>
  rowsOf('SELECT paired_at, kind, untrusted_episode, by_ms FROM clock_incident_queue ORDER BY id');

const reseal = (body: unknown): void => {
  db.run('UPDATE trusted_clock_marks SET sealed_body = ?', [
    seal.encryptString(JSON.stringify(body)),
  ]);
};

beforeAll(initMigratedDbTemplate);
beforeEach(() => {
  db = cloneMigratedDb();
  seal = aeadSafeStorage();
  sealAvailable = true;
  warn.mockReset();
  pair(100);
});
afterEach(() => {
  db.close();
});

describe('the sealed marks', () => {
  it('are null when nothing was ever saved', () => {
    expect(openStore().load()).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['an open episode', MARKS],
    ['no episode', { ...MARKS, episode: null }],
    ['no trusted time yet', NO_FLOOR],
  ])('come back after a restart with %s', (_label, marks) => {
    openStore().save(marks, []);
    openStore().save(marks, []);
    expect(openStore().load()).toEqual(marks);
  });

  it('hold no readable time in the database', () => {
    openStore().save(MARKS, []);
    const [[body] = []] = rowsOf('SELECT sealed_body FROM trusted_clock_marks');
    expect(Buffer.from(body as Uint8Array).toString('latin1')).not.toContain(String(T0));
  });

  it.each<[string, unknown]>([
    ['another version', { kind: 'trusted_clock_marks', v: 2, marks: MARKS }],
    ['another kind of body', { kind: 'cashier_offline_clock_hwm', v: 1, marks: MARKS }],
    ['no marks', { kind: 'trusted_clock_marks', v: 1 }],
    ['no object', 'marks'],
    [
      'a fractional floor',
      { kind: 'trusted_clock_marks', v: 1, marks: { ...MARKS, trustedFloorMs: 1.5 } },
    ],
    ['a text mark', { kind: 'trusted_clock_marks', v: 1, marks: { ...MARKS, wallSeenMs: 'x' } }],
    [
      'no episode count',
      { kind: 'trusted_clock_marks', v: 1, marks: { ...MARKS, lastEpisode: null } },
    ],
    [
      'a partial episode',
      { kind: 'trusted_clock_marks', v: 1, marks: { ...MARKS, episode: { number: 9 } } },
    ],
  ])('are lost, not trusted, when the body has %s', (_label, body) => {
    openStore().save(MARKS, []);
    reseal(body);
    expect(openStore().load()).toBeNull();
    expect(warn).toHaveBeenCalledWith({}, 'trusted_clock:marks_lost');
  });

  it('survive a seal that cannot be opened until there is a trusted time again', () => {
    openStore().save(MARKS, []);
    const rightSeal = seal;
    seal = aeadSafeStorage();
    const store = openStore();
    expect(store.load()).toBeNull();
    expect(() => {
      store.save(NO_FLOOR, []);
    }).toThrow();
    seal = rightSeal;
    expect(openStore().load()).toEqual(MARKS);

    const later = { ...NO_FLOOR, trustedFloorMs: T0 + DAY };
    store.save(later, []);
    store.save(NO_FLOOR, []);
    expect(rowsOf('SELECT COUNT(*) FROM trusted_clock_marks')).toEqual([[1]]);
  });

  it('are never read as lost while safeStorage is unavailable, and are not replaced', () => {
    openStore().save(MARKS, []);
    sealAvailable = false;
    const store = openStore();
    expect(() => store.load()).toThrow();
    expect(warn).toHaveBeenCalledWith(
      { operation: 'load', code: 'NO_SEAL' },
      'trusted_clock:store_failed',
    );
    expect(() => {
      store.save(NO_FLOOR, []);
    }).toThrow();
    sealAvailable = true;
    expect(store.load()).toEqual(MARKS);
  });

  it('throw when the database cannot be read, and the failure is logged once until it ends', () => {
    const store = openStore();
    db.run('ALTER TABLE trusted_clock_marks RENAME TO away');
    expect(() => store.load()).toThrow();
    expect(() => store.load()).toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      { operation: 'load', code: undefined },
      'trusted_clock:store_failed',
    );
    db.run('ALTER TABLE away RENAME TO trusted_clock_marks');
    expect(store.load()).toBeNull();
    db.run('ALTER TABLE trusted_clock_marks RENAME TO away');
    expect(() => store.load()).toThrow();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe('the incident queue', () => {
  it('names the pairing of the moment, and a repeat neither adds a row nor blocks the marks', () => {
    const store = openStore();
    store.save(MARKS, [INCIDENT, { ...INCIDENT, kind: 'rolled_back' }]);
    store.save({ ...MARKS, lastEpisode: 10 }, [{ ...INCIDENT, byMs: 2_000 }]);
    expect(store.load()?.lastEpisode).toBe(10);
    pair(200);
    store.save(MARKS, [INCIDENT]);
    expect(incidents()).toEqual([
      [100, 'ran_ahead', 9, 1_000],
      [100, 'rolled_back', 9, 1_000],
      [200, 'ran_ahead', 9, 1_000],
    ]);
  });

  it('keeps each value of an incident in its own column', () => {
    openStore().save(MARKS, [INCIDENT]);
    const columns =
      'tenant_id, branch_id, terminal_id, paired_at, kind, untrusted_episode, by_ms, ' +
      'trusted_floor_ms, from_wall_ms, anchored_at_ms';
    expect(rowsOf(`SELECT ${columns} FROM clock_incident_queue`)).toEqual([
      ['t', 'b', 'term', 100, 'ran_ahead', 9, 1_000, T0, T0 + 1, T0 + 2],
    ]);
  });

  it('keeps nothing for an unpaired till', () => {
    db.run('DELETE FROM terminal_assignment');
    openStore().save(MARKS, [INCIDENT]);
    expect(incidents()).toEqual([]);
    expect(openStore().load()).toEqual(MARKS);
  });

  it('is written with the marks or not at all', () => {
    const store = openStore();
    store.save({ ...MARKS, lastEpisode: 1 }, []);
    db.run('ALTER TABLE clock_incident_queue RENAME TO away');
    expect(() => {
      store.save(MARKS, [INCIDENT]);
    }).toThrow();
    db.run('ALTER TABLE away RENAME TO clock_incident_queue');
    expect(store.load()?.lastEpisode).toBe(1);
  });
});

describe('the clock over the sealed store', () => {
  let trueMs: number;
  let mono: number;
  let wallOffset: number;
  let clock: TrustedClock;

  const restart = (): void => {
    mono = 5;
    clock = new TrustedClock({
      monotonicMs: () => mono,
      wallMs: () => trueMs + wallOffset,
      store: openStore(),
    });
  };
  const pass = (ms: number): void => {
    trueMs += ms;
    mono += ms;
  };
  const online = (): void => {
    clock.observe(trueMs, mono);
  };

  beforeEach(() => {
    trueMs = T0;
    wallOffset = 0;
    restart();
    online();
  });

  it('stays frozen at the last trusted instant through offline restarts, then reports one episode', () => {
    pass(MINUTE);
    const frozen = clock.read().lowerMs;
    expect(frozen).toBe(T0 + MINUTE);

    wallOffset = DAY;
    restart();
    const first = clock.read();
    expect(first).toMatchObject({ state: 'unverified', lowerMs: frozen });
    pass(MINUTE);
    clock.read();
    wallOffset = 0;
    restart();
    expect(clock.read()).toEqual({
      state: 'suspect',
      lowerMs: frozen,
      upperMs: trueMs,
      untrustedEpisode: first.untrustedEpisode,
    });

    pass(MINUTE);
    online();
    expect(clock.read()).toMatchObject({ state: 'anchored', lowerMs: trueMs });
    expect(incidents().map(([, kind, episode]) => [kind, episode])).toEqual([
      ['ran_ahead', first.untrustedEpisode],
      ['rolled_back', first.untrustedEpisode],
    ]);
    restart();
    expect(clock.read().untrustedEpisode).toBe((first.untrustedEpisode ?? 0) + 1);
  });

  it('has no trusted time after the marks are lost, and never reuses an episode number', () => {
    pass(MINUTE);
    restart();
    const before = clock.read().untrustedEpisode ?? 0;
    db.run('DELETE FROM trusted_clock_marks');
    pass(MINUTE);
    restart();
    expect(clock.read()).toMatchObject({ lowerMs: null, untrustedEpisode: null });
    online();
    restart();
    expect(clock.read().untrustedEpisode).toBeGreaterThan(before);
  });

  it('queues an incident of a wall clock set past the last date there is', () => {
    wallOffset = 9e15 - trueMs;
    restart();
    clock.read();
    wallOffset = 0;
    online();
    expect(incidents()[0]?.slice(0, 2)).toEqual([100, 'ran_ahead']);
  });
});
