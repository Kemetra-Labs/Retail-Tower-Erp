/** RTV-20 — the manager's clock repair on the migrated till database, with the real clock and sealed store. */
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuditEvent } from '../../../shared/audit/event-shape.js';
import { AuditEmitter } from '../../audit/audit-emitter.js';
import { bindAuditEventsStoreDb } from '../../audit/audit-events-store.js';
import { handleFor } from '../../catalogue/__tests__/__helpers__/catalogue-fixture.js';
import {
  cloneMigratedDb,
  initMigratedDbTemplate,
} from '../../db/__tests__/__helpers__/migrated-db.js';
import { aeadSafeStorage } from '../../operator/__tests__/__helpers__/offline-grant-fixture.js';
import type { OperatorSessionRecord } from '../../operator/session-manager.js';
import { createClockRepair } from '../clock-repair.js';
import { createSealedClockStore } from '../sealed-store.js';
import { TrustedClock } from '../trusted-clock.js';

const DAY = 24 * 60 * 60_000;
const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const MANAGER = {
  id: 'sess-1',
  role: 'manager',
  operator_id: 'op-1',
  tenant_id: 't',
  branch_id: 'b',
  lock_state: 'active',
} as OperatorSessionRecord;

let db: SqlJsDatabase;
let clock: TrustedClock;
let seal: ReturnType<typeof aeadSafeStorage>;
let session: OperatorSessionRecord | null;
let terminalId: string | null;
let fromList: boolean;
let mono: number;
let wall: number;
let emit: (event: AuditEvent) => void;
/** What the server answers when the till asks again. */
let onCheck: () => void;
const afresh = vi.fn();
const logger = { info: vi.fn(), warn: vi.fn() };

/** The clock as the next start of the till finds it. */
function boot(): TrustedClock {
  return new TrustedClock({
    monotonicMs: () => mono,
    wallMs: () => wall,
    store: createSealedClockStore({
      db: handleFor(db),
      safeStorage: seal,
      now: () => new Date(NOW),
      logger: { warn: vi.fn() },
    }),
  });
}

const hear = (serverMs: number): void => {
  clock.observe(serverMs, mono);
};
const rows = (sql: string): unknown[] => db.exec(sql)[0]?.values ?? [];
const audits = (): unknown[] =>
  rows(
    `SELECT originating_terminal_id, acting_operator_id, payload FROM audit_events
     WHERE action_category = 'terminal.trusted_clock.repaired'`,
  );

function repair(): ReturnType<ReturnType<typeof createClockRepair>> {
  return createClockRepair({
    db: handleFor(db),
    clock,
    checks: {
      now: () => {
        onCheck();
        return Promise.resolve();
      },
      afresh,
    },
    getSession: () => session,
    getTerminalId: () => terminalId,
    pricesFromList: () => fromList,
    audit: {
      emit: (event) => {
        emit(event);
      },
    },
    logger,
  })();
}

beforeAll(initMigratedDbTemplate);
beforeEach(() => {
  vi.clearAllMocks();
  db = cloneMigratedDb();
  db.run(
    `INSERT INTO terminal_assignment (id, tenant_id, branch_id, terminal_id, terminal_label, paired_at)
     VALUES (1, 't', 'b', 'term', 'Till 1', 100)`,
  );
  const audit = new AuditEmitter(bindAuditEventsStoreDb(handleFor(db)));
  emit = (event) => {
    audit.emit(event);
  };
  mono = 1_000;
  wall = NOW;
  seal = aeadSafeStorage();
  clock = boot();
  session = MANAGER;
  terminalId = 'term';
  fromList = true;
  hear(NOW + 3 * DAY);
  hear(NOW);
  db.run(
    `INSERT INTO pricing_sync_state (id, tenant_id, branch_id, terminal_id, paired_at, last_check_ms)
     VALUES (1, 't', 'b', 'term', 100, ?)`,
    [NOW + 3 * DAY],
  );
  onCheck = () => {
    mono += 5;
    hear(NOW + 5);
  };
});
afterEach(() => {
  db.close();
});

describe('the clock repair', () => {
  it('takes the time the server gives now, records who asked, and forgets the last check', async () => {
    expect(await repair()).toEqual({ kind: 'ok' });
    expect(clock.read()).toMatchObject({ state: 'anchored', lowerMs: NOW + 5 });
    expect(audits()).toEqual([
      ['term', 'op-1', JSON.stringify({ floor_ms: NOW + 3 * DAY, server_ms: NOW + 5 })],
    ]);
    expect(rows('SELECT last_check_ms FROM pricing_sync_state')).toEqual([[null]]);
    expect(afresh).toHaveBeenCalledTimes(1);
    expect(await repair()).toEqual({ kind: 'refused', reason: 'not_needed' });
  });

  it.each<[string, () => unknown]>([
    ['nobody', () => (session = null)],
    ['a cashier', () => (session = { ...MANAGER, role: 'cashier' })],
    ['a locked session', () => (session = { ...MANAGER, lock_state: 'locked' })],
    ['a till that is not paired', () => (terminalId = null)],
  ])('is not for %s', async (_name, change) => {
    change();
    expect(await repair()).toEqual({ kind: 'refused', reason: 'not_allowed' });
  });

  it('is not needed while prices come from the catalogue', async () => {
    fromList = false;
    expect(await repair()).toEqual({ kind: 'refused', reason: 'not_needed' });
  });

  it.each([
    ['not_confirmed', 'the server does not answer', () => undefined],
    [
      'not_confirmed',
      'the same answer comes again',
      () => {
        mono += 5;
        hear(NOW);
      },
    ],
    [
      'not_confirmed',
      'the two answers disagree',
      () => {
        mono += 5;
        hear(NOW - 30 * DAY);
      },
    ],
    [
      'not_confirmed',
      'the second answer is ahead of the first by more than the time between them',
      () => {
        mono += 5;
        hear(NOW + 9_000);
      },
    ],
    [
      'not_confirmed',
      'the till slept and has not heard from the server since',
      () => {
        clock.resumed();
      },
    ],
    [
      'server_doubtful',
      "the device's own clock agrees with the time already trusted",
      () => {
        wall = NOW + 3 * DAY;
        mono += 5;
        hear(NOW + 5);
      },
    ],
    [
      'not_needed',
      'the next answer agrees with the till',
      () => {
        hear(NOW + 3 * DAY);
      },
    ],
    [
      'not_allowed',
      'another person signed in',
      () => {
        hear(NOW + 5);
        session = { ...MANAGER, id: 'sess-2' };
      },
    ],
    [
      'not_allowed',
      'the session locks meanwhile',
      () => {
        mono += 5;
        hear(NOW + 5);
        session = { ...MANAGER, lock_state: 'locked' };
      },
    ],
    [
      'not_allowed',
      'the manager becomes a cashier meanwhile',
      () => {
        mono += 5;
        hear(NOW + 5);
        session = { ...MANAGER, role: 'cashier' };
      },
    ],
    [
      'not_allowed',
      'the till is unpaired meanwhile',
      () => {
        mono += 5;
        hear(NOW + 5);
        terminalId = null;
      },
    ],
  ] as [string, string, () => void][])(
    'is refused as %s when %s',
    async (reason, _when, answer) => {
      onCheck = answer;
      expect(await repair()).toEqual({ kind: 'refused', reason });
      expect(clock.read().lowerMs).toBe(NOW + 3 * DAY);
      expect(audits()).toEqual([]);
    },
  );

  it('allows for the time the two answers spent on the way', async () => {
    onCheck = () => {
      const startedAt = mono;
      // Read by the server as the request began, and three seconds on the way back.
      mono += 3_000;
      clock.observe(NOW + 500, startedAt);
    };
    expect(await repair()).toEqual({ kind: 'ok' });
  });

  it('does nothing when the till cannot save its clock', async () => {
    vi.spyOn(clock, 'read').mockReturnValue({
      state: 'unverified',
      lowerMs: null,
      upperMs: NOW + 3 * DAY,
      untrustedEpisode: null,
    });
    expect(await repair()).toEqual({ kind: 'refused', reason: 'failed' });
    expect(audits()).toEqual([]);
  });

  it('works for a device whose own clock is wrong too, but not on the side of the trusted time', async () => {
    wall = NOW - 400 * DAY;
    onCheck = () => {
      mono += 5;
      hear(NOW + 5);
    };
    expect(await repair()).toEqual({ kind: 'ok' });
  });

  it('changes nothing when the record cannot be written', async () => {
    emit = () => {
      throw new Error('disk');
    };
    expect(await repair()).toEqual({ kind: 'refused', reason: 'failed' });
    expect(clock.read().lowerMs).toBe(NOW + 3 * DAY);
    expect(audits()).toEqual([]);
    // Nor on disk, where the marks were saved before the record failed.
    expect(boot().read().lowerMs).toBe(NOW + 3 * DAY);
    expect(rows('SELECT last_check_ms FROM pricing_sync_state')).toEqual([[NOW + 3 * DAY]]);
    expect(afresh).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});
