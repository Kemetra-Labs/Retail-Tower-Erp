/**
 * RTV-20 B4 — `PricingReportSender` over the migrated till database and the real client, against a fake
 * Backend-Core that answers by the contract's Retry rules (`pricing/pos-pricing.yaml`).
 */
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleFor } from '../../catalogue/__tests__/__helpers__/catalogue-fixture.js';
import {
  cloneMigratedDb,
  initMigratedDbTemplate,
} from '../../db/__tests__/__helpers__/migrated-db.js';
import { createPricingStreamClient } from '../pricing-stream-client.js';
import { ProjectionStore } from '../projection-store.js';
import { PricingReportSender } from '../report-sender.js';

const T0 = Date.parse('2026-12-23T20:00:00.000Z');
type Sent = { readonly path: string; readonly body: Record<string, unknown> };

let db: SqlJsDatabase;
let sent: Sent[];
let headers: Headers;
let stopped: boolean;
let answer: (request: Sent) => number | null;
let readDeviceToken: () => Promise<string | null>;
let sender: PricingReportSender;
const logger = { warn: vi.fn() };

function pair(pairedAt: number): void {
  db.run('DELETE FROM terminal_assignment');
  db.run(
    `INSERT INTO terminal_assignment (id, tenant_id, branch_id, terminal_id, terminal_label, paired_at)
     VALUES (1, 't', 'b', 'term', 'Till 1', ?)`,
    [pairedAt],
  );
}

function queueAck(
  revision: number,
  status: string,
  over: { code?: string; at?: number } = {},
): void {
  db.run(
    `INSERT OR REPLACE INTO pricing_ack_queue (tenant_id, branch_id, terminal_id, paired_at, status,
       store_revision, time_basis_epoch, failure_code, applied_at_ms, clock_state)
     VALUES ('t', 'b', 'term', 100, ?, ?, 0, ?, ?, 'anchored')`,
    [status, revision, over.code ?? null, over.at ?? null],
  );
}

function queueIncident(episode: number, fromMs = T0): void {
  db.run(
    `INSERT INTO clock_incident_queue (tenant_id, branch_id, terminal_id, paired_at, kind,
       untrusted_episode, by_ms, trusted_floor_ms, from_wall_ms, anchored_at_ms)
     VALUES ('t', 'b', 'term', 100, 'ran_ahead', ?, 5, ?, ?, ?)`,
    [episode, T0, fromMs, T0],
  );
}

const column = (sql: string): unknown[] => (db.exec(sql)[0]?.values ?? []).map(([v]) => v);
const ackRevisions = (): unknown[] =>
  column('SELECT store_revision FROM pricing_ack_queue ORDER BY id');
const episodes = (): unknown[] =>
  column('SELECT untrusted_episode FROM clock_incident_queue ORDER BY id');
const episodesOf = ({ body }: Sent): unknown[] =>
  ((body['incidents'] ?? []) as Record<string, unknown>[]).map((i) => i['untrustedEpisode']);
const isAck = ({ path }: Sent): boolean => path.endsWith('/acks');

beforeAll(initMigratedDbTemplate);
beforeEach(() => {
  vi.clearAllMocks();
  db = cloneMigratedDb();
  pair(100);
  sent = [];
  stopped = false;
  answer = () => 202;
  readDeviceToken = () => Promise.resolve('device-token');
  const handle = handleFor(db);
  sender = new PricingReportSender({
    db: handle,
    client: createPricingStreamClient({
      baseUrl: 'https://bc.test',
      fetch: (input, init) => {
        const request = {
          path: new URL(input as string).pathname,
          body: JSON.parse(init?.body as string) as Record<string, unknown>,
        };
        sent.push(request);
        headers = new Headers(init?.headers);
        const status = answer(request);
        return status === null
          ? Promise.reject(new Error('offline'))
          : Promise.resolve(new Response(null, { status }));
      },
    }),
    currentScope: () => ProjectionStore.currentScope(handle),
    readDeviceToken: () => readDeviceToken(),
    isStopped: () => stopped,
    logger,
  });
});
afterEach(() => {
  db.close();
});

describe('acks', () => {
  it('are sent in order with exactly the fields their status allows, and then go', async () => {
    queueAck(1, 'received');
    queueAck(1, 'applied', { at: T0 });
    queueAck(2, 'failed', { code: 'hash_mismatch' });
    expect(await sender.flush()).toEqual({ kind: 'idle' });
    const common = { timeBasisEpoch: 0, clockState: 'anchored' };
    expect(sent).toEqual([
      {
        path: '/api/pos/v1/pricing/acks',
        body: { status: 'received', storeRevision: 1, ...common },
      },
      {
        path: '/api/pos/v1/pricing/acks',
        body: {
          status: 'applied',
          storeRevision: 1,
          ...common,
          deviceAppliedAt: '2026-12-23T20:00:00.000Z',
        },
      },
      {
        path: '/api/pos/v1/pricing/acks',
        body: { status: 'failed', storeRevision: 2, ...common, failureCode: 'hash_mismatch' },
      },
    ]);
    expect(headers.get('authorization')).toBe('Bearer device-token');
    expect(headers.get('x-pos-pricing-capable')).toBe('1');
    expect(headers.get('content-type')).toBe('application/json');
    expect(ackRevisions()).toEqual([]);
  });

  it.each([400, 404])(
    'refused with %s are logged and dropped; the next one goes on',
    async (code) => {
      queueAck(1, 'received');
      queueAck(2, 'received');
      answer = ({ body }) => (body['storeRevision'] === 1 ? code : 202);
      expect(await sender.flush()).toEqual({ kind: 'idle' });
      expect(ackRevisions()).toEqual([]);
      expect(logger.warn).toHaveBeenCalledWith(
        { queue: 'pricing_ack_queue', status: code, rows: 1 },
        'pricing_reports:refused',
      );
    },
  );

  it.each([401, 409, 500, null])('answered %s wait, and do not hold up incidents', async (code) => {
    queueAck(1, 'received');
    queueAck(2, 'received');
    queueIncident(1);
    answer = (request) => (isAck(request) ? code : 202);
    expect(await sender.flush()).toEqual({ kind: 'undelivered' });
    expect(sent.filter(isAck)).toHaveLength(1);
    expect(ackRevisions()).toEqual([1, 2]);
    expect(episodes()).toEqual([]);
  });

  it('that failed again while being sent stay for the next run', async () => {
    queueAck(1, 'failed', { code: 'transport' });
    answer = () => {
      queueAck(1, 'failed', { code: 'storage' });
      return 202;
    };
    await sender.flush();
    expect(column('SELECT failure_code FROM pricing_ack_queue')).toEqual(['storage']);
  });
});

describe('clock incidents', () => {
  it('go together, at most 100 at a time', async () => {
    for (let n = 1; n <= 101; n += 1) queueIncident(n);
    expect(await sender.flush()).toEqual({ kind: 'idle' });
    expect(sent.map((s) => s.path)).toEqual(['/api/pos/v1/pricing/clock-incidents']);
    expect((sent[0]?.body['incidents'] as unknown[])[0]).toEqual({
      kind: 'ran_ahead',
      untrustedEpisode: 1,
      byMs: 5,
      trustedFloor: '2026-12-23T20:00:00.000Z',
      from: '2026-12-23T20:00:00.000Z',
      anchoredAt: '2026-12-23T20:00:00.000Z',
    });
    expect(episodes()).toEqual([101]);
    await sender.flush();
    expect(episodes()).toEqual([]);
  });

  it.each([
    ['far in the future', Date.parse('+020000-01-01T00:00:00.000Z'), '9999-12-31T23:59:59.999Z'],
    ['before 1970', -1, '1970-01-01T00:00:00.000Z'],
  ])('carry a till time %s that the contract can hold', async (_label, fromMs, from) => {
    queueIncident(1, fromMs);
    await sender.flush();
    expect(sent[0]?.body['incidents']).toMatchObject([{ from }]);
  });

  it('refused together are sent one by one, and only the refused one is dropped for it', async () => {
    for (const n of [1, 2, 3]) queueIncident(n);
    answer = (request) => (episodesOf(request).includes(2) ? 400 : 202);
    expect(await sender.flush()).toEqual({ kind: 'idle' });
    expect(sent.map(episodesOf)).toEqual([[1, 2, 3], [1], [2], [3]]);
    expect(episodes()).toEqual([]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('keep what is left when the connection ends between them', async () => {
    for (const n of [1, 2, 3]) queueIncident(n);
    answer = (request) => {
      const list = episodesOf(request);
      return list.length > 1 ? 400 : list[0] === 1 ? 202 : null;
    };
    expect(await sender.flush()).toEqual({ kind: 'undelivered' });
    expect(episodes()).toEqual([2, 3]);
  });

  it('are dropped together when the store is gone, and wait after any other answer', async () => {
    queueIncident(1);
    queueIncident(2);
    answer = () => 503;
    expect(await sender.flush()).toEqual({ kind: 'undelivered' });
    expect(episodes()).toEqual([1, 2]);
    answer = () => 404;
    expect(await sender.flush()).toEqual({ kind: 'idle' });
    expect(sent.map(episodesOf)).toEqual([
      [1, 2],
      [1, 2],
    ]);
    expect(episodes()).toEqual([]);
  });
});

describe('the pairing and the stop', () => {
  beforeEach(() => {
    queueAck(1, 'received');
    queueIncident(1);
  });

  it('sends nothing without a pairing or a token, and keeps the rows', async () => {
    readDeviceToken = () => Promise.resolve(null);
    expect(await sender.flush()).toEqual({ kind: 'idle' });
    db.run('DELETE FROM terminal_assignment');
    expect(await sender.flush()).toEqual({ kind: 'idle' });
    expect(sent).toEqual([]);
    expect([ackRevisions(), episodes()]).toEqual([[1], [1]]);
  });

  it('never sends the rows of an earlier pairing: they go', async () => {
    pair(200);
    expect(await sender.flush()).toEqual({ kind: 'idle' });
    expect(sent).toEqual([]);
    expect([ackRevisions(), episodes()]).toEqual([[], []]);
  });

  it('sends nothing when the till is paired again while the token is read', async () => {
    readDeviceToken = () => {
      pair(200);
      return Promise.resolve('new-token');
    };
    expect(await sender.flush()).toEqual({ kind: 'idle' });
    expect(sent).toEqual([]);
  });

  it('keeps what a new pairing queued while the old one was sending', async () => {
    answer = (request) => {
      if (isAck(request)) {
        pair(200);
        queueIncident(9);
        db.run('UPDATE clock_incident_queue SET paired_at = 200 WHERE untrusted_episode = 9');
      }
      return 202;
    };
    await sender.flush();
    expect(episodes()).toEqual([9]);
  });

  it('sends nothing when it is stopped while the token is read', async () => {
    readDeviceToken = () => {
      stopped = true;
      return Promise.resolve('device-token');
    };
    await sender.flush();
    expect(sent).toEqual([]);
  });

  it('ends a one-by-one report at the stop', async () => {
    queueIncident(2);
    answer = (request) => {
      if (isAck(request)) return 202;
      if (episodesOf(request).length > 1) stopped = true;
      return 400;
    };
    await sender.flush();
    expect(sent.filter((s) => !isAck(s))).toHaveLength(1);
    expect(episodes()).toEqual([1, 2]);
  });

  it('changes nothing after the stop', async () => {
    answer = () => {
      stopped = true;
      return 202;
    };
    await sender.flush();
    expect(sent).toHaveLength(1);
    expect([ackRevisions(), episodes()]).toEqual([[1], [1]]);
  });
});
