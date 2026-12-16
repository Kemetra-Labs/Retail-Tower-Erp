/**
 * RT-1836 — one drain of the lost-demand queue, on the real migrated schema:
 *   • no envelope or no pairing → nothing sent, rows stay queued;
 *   • 2xx → sent; a final refusal (a 429 daily cap included) → refused and never resent;
 *   • retry → pending with backoff, then resent with the same key;
 *   • unauthorized → the drain stops and no row is touched;
 *   • unreachable (offline) → the drain stops at once, the row untouched; it goes after reconnect;
 *   • a stop latched mid-send writes nothing more.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Database as SqlJsDatabase } from 'sql.js';

import {
  freshCatalogueDb,
  handleFor,
  initCatalogueSql,
} from '../../catalogue/__tests__/__helpers__/catalogue-fixture.js';
import type { LostDemandSendInput, LostDemandSendOutcome } from '../event-client.js';
import { drainLostDemand, type LostDemandDrainDeps } from '../event-drain.js';
import { bindLostDemandStore, type LostDemandScope } from '../event-store.js';

const SCOPE: LostDemandScope = {
  tenantId: 'tenant-1',
  branchId: 'branch-1',
  terminalId: 'terminal-1',
};
const ID_1 = '0192f5a2-3b4c-7d8e-9f01-000000000001';
const ID_2 = '0192f5a2-3b4c-7d8e-9f01-000000000002';
const CASHIER = '0192f5a2-3b4c-7d8e-9f01-0000000000c1';
const T0 = '2026-12-15T10:00:00.000Z';
const BACKOFF = { baseMs: 5_000, maxMs: 300_000 };

let db: SqlJsDatabase;

beforeAll(async () => {
  await initCatalogueSql();
});

beforeEach(() => {
  db = freshCatalogueDb();
});

afterEach(() => {
  db.close();
});

function seed(id: string, at = T0, cashier: string | null = null): void {
  bindLostDemandStore(handleFor(db)).enqueue({
    clientEventId: id,
    scope: SCOPE,
    subject: { item_kind: 'barcode', barcode: '111' },
    reason: 'not_carried',
    quantity: 1,
    businessDay: '2026-12-15',
    cashierUserId: cashier,
    at,
  });
}

function state(): unknown[][] {
  return (
    db.exec(
      'SELECT client_event_id, state, attempts, last_status, next_attempt_at FROM lost_demand_events ORDER BY enqueued_at, client_event_id',
    )[0]?.values ?? []
  );
}

function fakeClient(answers: LostDemandSendOutcome[]) {
  const sent: LostDemandSendInput[] = [];
  return {
    sent,
    send(input: LostDemandSendInput): Promise<LostDemandSendOutcome> {
      sent.push(input);
      return Promise.resolve(answers.shift() ?? { kind: 'accepted', status: 201 });
    },
  };
}

function deps(
  client: ReturnType<typeof fakeClient>,
  o: Partial<LostDemandDrainDeps> = {},
): LostDemandDrainDeps {
  return {
    store: bindLostDemandStore(handleFor(db)),
    client,
    scope: () => SCOPE,
    getEnvelope: () => 'env-1',
    readDeviceToken: () => Promise.resolve(null),
    now: () => new Date(T0),
    isStopped: () => false,
    backoff: BACKOFF,
    ...o,
  };
}

describe('RT-1836 — lost demand drain', () => {
  it('waits for an operator envelope: nothing sent, the row stays queued', async () => {
    seed(ID_1);
    const client = fakeClient([]);
    expect(await drainLostDemand(deps(client, { getEnvelope: () => null }))).toEqual({
      kind: 'idle',
    });
    expect(await drainLostDemand(deps(client, { getEnvelope: () => '' }))).toEqual({
      kind: 'idle',
    });
    expect(client.sent).toEqual([]);
    expect(state()).toEqual([[ID_1, 'pending', 0, null, T0]]);
  });

  it('sends nothing while unpaired', async () => {
    seed(ID_1);
    const client = fakeClient([]);
    expect(await drainLostDemand(deps(client, { scope: () => null }))).toEqual({ kind: 'idle' });
    expect(client.sent).toEqual([]);
  });

  it('marks a 2xx sent, with the row and the envelope on the wire', async () => {
    seed(ID_1);
    const client = fakeClient([{ kind: 'accepted', status: 201 }]);
    expect(await drainLostDemand(deps(client))).toEqual({ kind: 'progress' });
    expect(client.sent[0]?.event.client_event_id).toBe(ID_1);
    expect(client.sent[0]?.token).toBe('env-1');
    expect(state()).toEqual([[ID_1, 'sent', 0, 201, T0]]);
  });

  it.each([400, 409, 422, 429])(
    'refuses a final %i for good and never resends it',
    async (status) => {
      seed(ID_1);
      const refused: unknown[] = [];
      const client = fakeClient([{ kind: 'refused', status }]);
      await drainLostDemand(deps(client, { onRefused: (id, s) => refused.push([id, s]) }));
      expect(state()).toEqual([[ID_1, 'refused', 0, status, T0]]);
      expect(refused).toEqual([[ID_1, status]]);
      await drainLostDemand(deps(client));
      expect(client.sent).toHaveLength(1);
    },
  );

  it('keeps a retry pending with backoff, then resends it with the same key', async () => {
    seed(ID_1);
    const client = fakeClient([
      { kind: 'retry', status: 429 },
      { kind: 'accepted', status: 200 },
    ]);
    expect(await drainLostDemand(deps(client))).toEqual({ kind: 'retry' });
    expect(state()).toEqual([[ID_1, 'pending', 1, 429, '2026-12-15T10:00:05.000Z']]);
    await drainLostDemand(deps(client, { now: () => new Date('2026-12-15T10:00:04.000Z') }));
    expect(client.sent).toHaveLength(1);
    await drainLostDemand(deps(client, { now: () => new Date('2026-12-15T10:00:05.000Z') }));
    expect(client.sent.map((s) => s.event.client_event_id)).toEqual([ID_1, ID_1]);
    expect(state()[0]?.[1]).toBe('sent');
  });

  it('stops on unauthorized without touching the row', async () => {
    seed(ID_1);
    seed(ID_2);
    const client = fakeClient([{ kind: 'unauthorized', status: 401 }]);
    expect(await drainLostDemand(deps(client))).toEqual({ kind: 'retry' });
    expect(client.sent).toHaveLength(1);
    expect(state().map((r) => [r[1], r[2]])).toEqual([
      ['pending', 0],
      ['pending', 0],
    ]);
  });

  it('stops at once when offline, the row untouched, and sends it after reconnect', async () => {
    seed(ID_1);
    seed(ID_2);
    const client = fakeClient([{ kind: 'unreachable' }]);
    expect(await drainLostDemand(deps(client))).toEqual({ kind: 'undelivered' });
    expect(state().map((r) => [r[1], r[2]])).toEqual([
      ['pending', 0],
      ['pending', 0],
    ]);
    expect(await drainLostDemand(deps(client))).toEqual({ kind: 'progress' });
    expect(client.sent.map((s) => s.event.client_event_id)).toEqual([ID_1, ID_1, ID_2]);
    expect(state().map((r) => r[1])).toEqual(['sent', 'sent']);
  });

  it('writes nothing once stopped mid-send', async () => {
    seed(ID_1);
    let stopped = false;
    const client = {
      sent: [] as LostDemandSendInput[],
      send: (): Promise<LostDemandSendOutcome> => {
        stopped = true;
        return Promise.resolve({ kind: 'accepted', status: 201 });
      },
    };
    await drainLostDemand(deps(client, { isStopped: () => stopped }));
    expect(state()[0]?.[1]).toBe('pending');
  });

  it('never starts another send after the envelope changed mid-batch; the rest wait', async () => {
    seed(ID_1, T0);
    seed(ID_2, '2026-12-15T10:00:01.000Z');
    let envelope = 'env-1';
    const client = fakeClient([]);
    const send = client.send.bind(client);
    client.send = (input) => {
      envelope = 'env-2'; // the manager signed out and another operator signed in while this send ran
      return send(input);
    };
    await drainLostDemand(deps(client, { getEnvelope: () => envelope }));
    expect(client.sent.map((s) => [s.event.client_event_id, s.token])).toEqual([[ID_1, 'env-1']]);
    expect(state().map((r) => r.slice(0, 2))).toEqual([
      [ID_1, 'sent'],
      [ID_2, 'pending'],
    ]);
  });

  it('lets a newer due event go first after the oldest one was put back for a retry', async () => {
    seed(ID_1, T0);
    seed(ID_2, '2026-12-15T10:00:01.000Z');
    const client = fakeClient([{ kind: 'retry', status: 500 }]);
    expect(await drainLostDemand(deps(client))).toEqual({ kind: 'retry' });
    // Later than ID_1's retry time: both are due, and ID_2 (due since it was queued) goes first.
    const later = deps(client, { now: () => new Date('2026-12-15T10:10:00.000Z') });
    expect(await drainLostDemand(later)).toEqual({ kind: 'progress' });
    expect(client.sent.map((s) => s.event.client_event_id)).toEqual([ID_1, ID_2, ID_1]);
  });
});

describe('RT-1845 — the device path for rows an admitted cashier recorded', () => {
  it('sends cashier rows with the device token and other rows with the envelope', async () => {
    seed(ID_1, T0, CASHIER);
    seed(ID_2);
    const client = fakeClient([]);
    const outcome = await drainLostDemand(
      deps(client, { readDeviceToken: () => Promise.resolve('device-1') }),
    );
    expect(outcome).toEqual({ kind: 'progress' });
    expect(client.sent.map((s) => [s.event.client_event_id, s.token, s.path])).toEqual([
      [ID_1, 'device-1', 'device'],
      [ID_2, 'env-1', 'envelope'],
    ]);
    expect(state().map((r) => r[1])).toEqual(['sent', 'sent']);
  });

  it('delivers a cashier row with no operator signed in at all', async () => {
    seed(ID_1, T0, CASHIER);
    const client = fakeClient([]);
    const outcome = await drainLostDemand(
      deps(client, { getEnvelope: () => null, readDeviceToken: () => Promise.resolve('device-1') }),
    );
    expect(outcome).toEqual({ kind: 'progress' });
    expect(state()[0]?.[1]).toBe('sent');
  });

  it.each([
    ['no device token', () => Promise.resolve(null)],
    ['a device token read that throws', () => Promise.reject(new Error('keychain'))],
  ])('with %s, cashier rows wait and envelope rows still go', async (_name, readDeviceToken) => {
    seed(ID_1, T0, CASHIER);
    seed(ID_2);
    const client = fakeClient([]);
    await drainLostDemand(deps(client, { readDeviceToken }));
    expect(client.sent.map((s) => s.event.client_event_id)).toEqual([ID_2]);
    expect(state().map((r) => r[1])).toEqual(['pending', 'sent']);
  });

  it('falls a refused cashier claim (403) back to the envelope path: never lost, never refused', async () => {
    seed(ID_1, T0, CASHIER);
    const refused: unknown[] = [];
    const client = fakeClient([{ kind: 'refused', status: 403 }]);
    // No operator signed in: the row waits, as it did before RT-1845.
    await drainLostDemand(
      deps(client, {
        getEnvelope: () => null,
        readDeviceToken: () => Promise.resolve('device-1'),
        onRefused: (id, s) => refused.push([id, s]),
      }),
    );
    expect(refused).toEqual([]);
    expect(state()[0]?.slice(1, 4)).toEqual(['pending', 0, 403]);
    // A manager signs in: the row goes on the envelope path, with no cashier claim.
    await drainLostDemand(deps(client, { readDeviceToken: () => Promise.resolve('device-1') }));
    expect(client.sent.map((s) => [s.path, s.event.cashier_user_id])).toEqual([
      ['device', CASHIER],
      ['envelope', null],
    ]);
    expect(state()[0]?.[1]).toBe('sent');
  });

  it('still refuses a final non-403 answer on the device path for good', async () => {
    seed(ID_1, T0, CASHIER);
    const client = fakeClient([{ kind: 'refused', status: 422 }]);
    await drainLostDemand(deps(client, { readDeviceToken: () => Promise.resolve('device-1') }));
    expect(state()[0]?.slice(1, 4)).toEqual(['refused', 0, 422]);
  });

  it('stops before the envelope pass when the device pass finds the server unreachable', async () => {
    seed(ID_1, T0, CASHIER);
    seed(ID_2);
    const client = fakeClient([{ kind: 'unreachable' }]);
    const outcome = await drainLostDemand(
      deps(client, { readDeviceToken: () => Promise.resolve('device-1') }),
    );
    expect(outcome).toEqual({ kind: 'undelivered' });
    expect(client.sent.map((s) => s.path)).toEqual(['device']);
  });

  it('reports the more urgent outcome of the two passes', async () => {
    seed(ID_1, T0, CASHIER);
    seed(ID_2);
    const client = fakeClient([{ kind: 'retry', status: 503 }]);
    const outcome = await drainLostDemand(
      deps(client, { readDeviceToken: () => Promise.resolve('device-1') }),
    );
    expect(outcome).toEqual({ kind: 'retry' });
    expect(state().map((r) => r[1])).toEqual(['pending', 'sent']);
  });

  it('does not run the envelope pass once stopped during the device pass', async () => {
    seed(ID_1, T0, CASHIER);
    seed(ID_2);
    let stopped = false;
    const client = fakeClient([]);
    const send = client.send.bind(client);
    client.send = (input) => {
      stopped = true;
      return send(input);
    };
    await drainLostDemand(
      deps(client, {
        readDeviceToken: () => Promise.resolve('device-1'),
        isStopped: () => stopped,
      }),
    );
    expect(client.sent.map((s) => s.path)).toEqual(['device']);
  });
});
