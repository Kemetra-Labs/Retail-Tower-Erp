/**
 * RT-1836 — `registerLostDemandCapture` end to end on the real migrated schema, with a fake Backend-Core
 * and fake timers:
 *   • the `lostDemand:record` handler queues at once, also while offline (no request on the record path);
 *   • a paired-only drain is registered, with its stop on the worker registry;
 *   • the queued event goes on the next interval with the operator ENVELOPE as bearer and its own key;
 *   • with no operator signed in nothing is sent; it goes once an operator signs in;
 *   • offline: the row stays pending and goes after reconnect with the same key;
 *   • the queue survives a restart (a second wiring over the same DB sends the row queued by the first);
 *   • a 429 `daily_cap_reached` is settled refused and never resent.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database as SqlJsDatabase } from 'sql.js';

import {
  freshCatalogueDb,
  handleFor,
  initCatalogueSql,
} from '../../catalogue/__tests__/__helpers__/catalogue-fixture.js';
import type { PairedWorkerStarter } from '../../app/paired-workers.js';
vi.mock('../env.js', () => ({ resolveApiBaseUrl: () => 'https://default.test' }));

import {
  LOST_DEMAND_CAPTURE_INTERVAL_MS,
  registerLostDemandCapture,
  type LostDemandCaptureDeps,
} from '../lost-demand-capture.js';
import { LOST_DEMAND_IPC_CHANNELS } from '../../../shared/lost-demand/types.js';

const PAIRED = { tenant_id: 'tenant-1', branch_id: 'branch-1', terminal_id: 'terminal-1' };
const REQUEST = {
  item_kind: 'barcode',
  barcode: '6221000000099',
  reason: 'not_carried',
  quantity: 1,
};

let db: SqlJsDatabase;

beforeAll(async () => {
  await initCatalogueSql();
});

beforeEach(() => {
  db = freshCatalogueDb();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date('2026-12-15T10:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  db.close();
});

function rows(): unknown[][] {
  return (
    db.exec('SELECT client_event_id, state, last_status FROM lost_demand_events')[0]?.values ?? []
  );
}

let seq = 0;

const CASHIER = '0192f5a2-3b4c-7d8e-9f01-0000000000c1';

function harness(
  o: {
    status?: number;
    body?: unknown;
    envelope?: string | null;
    deviceToken?: string | null;
  } = {},
) {
  const starters = new Map<string, PairedWorkerStarter>();
  const stops = new Map<string, () => void>();
  const handlers = new Map<string, (event: unknown, req: unknown) => Promise<unknown>>();
  let envelope = o.envelope === undefined ? 'env-1' : o.envelope;
  /** RT-1845: an admitted cashier session (PIN sign-in: no envelope), or null. */
  let cashier: string | null = null;
  let online = true;
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
    online
      ? Promise.resolve(new Response(JSON.stringify(o.body ?? {}), { status: o.status ?? 201 }))
      : Promise.reject(new Error('offline')),
  );
  const deps: LostDemandCaptureDeps = {
    guardedIpcMain: {
      handle: ((channel: string, fn: (event: unknown, req: unknown) => Promise<unknown>) => {
        handlers.set(channel, fn);
      }) as never,
    },
    db: handleFor(db),
    backendFetch: fetch as never,
    pairingStore: {
      getStatus: () => Promise.resolve({ kind: 'paired', ...PAIRED } as never),
      getCurrentTerminalId: () => 'terminal-1',
    },
    pairedWorkersLatch: {
      register: (name, start) => {
        starters.set(name, start);
      },
    },
    operatorSessionManager: {
      getCurrent: () =>
        cashier !== null
          ? ({
              role: 'cashier',
              backend_session_id: '',
              user_id: cashier,
              admission_id: 'adm-1',
            } as never)
          : envelope === null
            ? null
            : ({ backend_session_id: 'bs-1' } as never),
    },
    readSendableDeviceToken: () =>
      Promise.resolve(o.deviceToken === undefined ? 'device-token-1' : o.deviceToken),
    operatorEnvelopeHolder: { get: (id) => (id === 'bs-1' ? envelope : null) },
    workerRegistry: {
      register: (name, stop) => {
        stops.set(name, stop);
      },
    },
    mainLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    baseUrl: 'https://api.test',
    mintId: () => `0192f5a2-3b4c-7d8e-9f01-${String(++seq).padStart(12, '0')}`,
  };
  return {
    deps,
    fetch,
    starters,
    stops,
    record: (req: unknown) => handlers.get(LOST_DEMAND_IPC_CHANNELS.RECORD)?.({}, req),
    signIn: (value: string | null) => {
      envelope = value;
    },
    signInCashier: (userId: string | null) => {
      cashier = userId;
    },
    setOnline: (value: boolean) => {
      online = value;
    },
  };
}

function start(h: ReturnType<typeof harness>) {
  registerLostDemandCapture(h.deps);
  const starter = h.starters.get('lost-demand capture');
  if (starter === undefined) throw new Error('drain starter not registered');
  starter(PAIRED);
}

async function tick(): Promise<void> {
  await vi.advanceTimersByTimeAsync(LOST_DEMAND_CAPTURE_INTERVAL_MS);
}

describe('RT-1836 — registerLostDemandCapture', () => {
  it('registers the channel, a paired-only drain and its worker stop', () => {
    const h = harness();
    registerLostDemandCapture(h.deps);
    expect([...h.starters.keys()]).toEqual(['lost-demand capture']);
    expect(h.stops.size).toBe(0);
    h.starters.get('lost-demand capture')?.(PAIRED);
    expect([...h.stops.keys()]).toEqual(['lost-demand capture interval']);
  });

  it('queues at once while offline, with no request on the record path', async () => {
    const h = harness();
    h.setOnline(false);
    registerLostDemandCapture(h.deps);
    await expect(h.record(REQUEST)).resolves.toEqual({ kind: 'recorded' });
    expect(rows()).toHaveLength(1);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('sends the queued event on the next interval with the operator envelope and its key', async () => {
    const h = harness();
    start(h);
    await h.record(REQUEST);
    await tick();
    expect(h.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = h.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.test/api/pos/v1/catalog/lost-demand');
    const headers = init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer env-1');
    const id = rows()[0]?.[0] as string;
    expect(headers['Idempotency-Key']).toBe(id);
    expect(JSON.parse(init.body as string)).toMatchObject({
      client_event_id: id,
      item_kind: 'barcode',
      barcode: '6221000000099',
      business_day: '2026-12-15',
    });
    expect(rows()).toEqual([[id, 'sent', 201]]);
  });

  it('waits for an operator, then sends', async () => {
    const h = harness({ envelope: null });
    start(h);
    h.signIn('env-1'); // the record needs a session; then the operator signs out
    await h.record(REQUEST);
    h.signIn(null);
    await tick();
    expect(h.fetch).not.toHaveBeenCalled();
    h.signIn('env-2');
    await tick();
    await tick();
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(rows()[0]?.[1]).toBe('sent');
  });

  it("RT-1845: sends a PIN cashier's event on the device path, with no envelope and no manager", async () => {
    const h = harness({ envelope: null });
    start(h);
    h.signInCashier(CASHIER.toUpperCase());
    await h.record({
      reason: 'out_of_stock',
      item_kind: 'barcode',
      barcode: '6221000000099',
      quantity: 1,
    });
    h.signInCashier(null); // the cashier signed out before the drain: the row still goes
    await tick();
    expect(h.fetch).toHaveBeenCalledTimes(1);
    const [, init] = h.fetch.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer device-token-1');
    expect(JSON.parse(init.body as string)).toMatchObject({ operator_user_id: CASHIER });
    await tick();
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });

  it('RT-1845: a cashier row waits while there is no sendable device token', async () => {
    const h = harness({ envelope: null, deviceToken: null });
    start(h);
    h.signInCashier(CASHIER);
    await h.record({
      reason: 'out_of_stock',
      item_kind: 'barcode',
      barcode: '6221000000099',
      quantity: 1,
    });
    await tick();
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('keeps the row through an outage and sends it after reconnect with the same key', async () => {
    const h = harness();
    start(h);
    await h.record(REQUEST);
    h.setOnline(false);
    await tick();
    expect(rows()[0]?.[1]).toBe('pending');
    h.setOnline(true);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const keys = h.fetch.mock.calls.map(
      (c) => (c[1].headers as Record<string, string>)['Idempotency-Key'],
    );
    expect(new Set(keys).size).toBe(1);
    expect(rows()[0]?.[1]).toBe('sent');
  });

  it('survives a restart: a second wiring sends the row the first one queued', async () => {
    const first = harness();
    registerLostDemandCapture(first.deps);
    await first.record(REQUEST);
    const second = harness();
    start(second);
    await tick();
    expect(second.fetch).toHaveBeenCalledTimes(1);
    expect(rows()[0]?.[1]).toBe('sent');
  });

  it('settles a 429 daily_cap_reached as refused and never resends it', async () => {
    const h = harness({
      status: 429,
      body: { error: { code: 'daily_cap_reached', message: 'x' } },
    });
    start(h);
    await h.record(REQUEST);
    await tick();
    await tick();
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(rows()[0]?.slice(1)).toEqual(['refused', 429]);
  });

  it('refuses to record while unpaired, and logs only the error name when enqueue fails', async () => {
    const unpaired = harness();
    unpaired.deps = {
      ...unpaired.deps,
      pairingStore: {
        getStatus: () => Promise.resolve({ kind: 'unpaired' } as never),
        getCurrentTerminalId: () => null,
      },
    };
    registerLostDemandCapture(unpaired.deps);
    const refusedAnswer = await unpaired.record(REQUEST);
    expect(refusedAnswer).not.toEqual({ kind: 'recorded' });
    expect(rows()).toHaveLength(0);

    for (const thrown of [new TypeError('boom'), 'not an error'] as unknown[]) {
      const h = harness();
      h.deps = {
        ...h.deps,
        mintId: () => {
          throw thrown;
        },
      };
      registerLostDemandCapture(h.deps);
      await h.record(REQUEST);
      expect(h.deps.mainLogger.warn).toHaveBeenCalledWith(
        { error: thrown instanceof Error ? 'TypeError' : 'unknown' },
        'lost_demand:enqueue_failed',
      );
    }
  });

  it('defaults the base URL, sends nothing with no current terminal, and logs an unexpected drain fault', async () => {
    const h = harness();
    let terminal: string | null = null;
    const withoutBaseUrl: LostDemandCaptureDeps = { ...h.deps };
    delete (withoutBaseUrl as { baseUrl?: string }).baseUrl;
    h.deps = {
      ...withoutBaseUrl,
      pairingStore: { ...h.deps.pairingStore, getCurrentTerminalId: () => terminal },
    };
    start(h);
    await h.record(REQUEST);
    await tick();
    expect(h.fetch).not.toHaveBeenCalled();
    terminal = 'terminal-1';
    await tick();
    expect(h.fetch.mock.calls[0]?.[0]).toBe('https://default.test/api/pos/v1/catalog/lost-demand');

    db.run('DROP TABLE lost_demand_events');
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(h.deps.mainLogger.error).toHaveBeenCalledWith(
      expect.anything(),
      'lost_demand:drain_unexpected',
    );
  });

  it('stops the drain through its worker stop: nothing is sent after it', async () => {
    const h = harness();
    start(h);
    await h.record(REQUEST);
    h.stops.get('lost-demand capture interval')?.();
    await tick();
    await tick();
    expect(h.fetch).not.toHaveBeenCalled();
    expect(rows()[0]?.[1]).toBe('pending');
  });
});
