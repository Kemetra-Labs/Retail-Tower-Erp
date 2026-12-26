/**
 * RTV-20 B4 — the pricing stream end to end on the till: the real client, driver, store and trusted
 * clock over the migrated till database, against a fake Backend-Core (spec 043 §5.3, §5.4, §7.1 and the
 * §12.2 "Apply" row).
 */
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleFor } from '../../catalogue/__tests__/__helpers__/catalogue-fixture.js';
import {
  cloneMigratedDb,
  initMigratedDbTemplate,
} from '../../db/__tests__/__helpers__/migrated-db.js';
import type { ClockMarks } from '../../trusted-clock/marks.js';
import { TrustedClock } from '../../trusted-clock/trusted-clock.js';
import { createPricingStreamClient } from '../pricing-stream-client.js';
import { PriceChecks } from '../price-checks.js';
import { ProjectionStore } from '../projection-store.js';
import { PricingStreamDriver } from '../stream-driver.js';
import {
  FakePricingServer,
  PRODUCT_A,
  PRODUCT_B,
  priceList,
  wireSegment,
} from './pricing-server.js';

const T0 = Date.parse('2026-12-23T20:00:00.000Z');
const MINUTE = 60_000;

let db: SqlJsDatabase;
let nowMs: number;
let server: FakePricingServer;
let driver: PricingStreamDriver;
let token: string | null;
let clockStoreFails: boolean;
let marks: ClockMarks | null;
let pauses: number;
let onPause: () => void;
const logger = { info: vi.fn(), warn: vi.fn() };
let clock: TrustedClock;

const onManifestRead = vi.fn();

function pair(pairedAt: number): void {
  db.run('DELETE FROM terminal_assignment');
  db.run(
    `INSERT INTO terminal_assignment (id, tenant_id, branch_id, terminal_id, terminal_label, paired_at)
     VALUES (1, 't', 'b', 'term', 'Till 1', ?)`,
    [pairedAt],
  );
}

/** A new process on the same database. */
function start(): void {
  const startedAt = nowMs;
  clock = new TrustedClock({
    monotonicMs: () => nowMs - startedAt,
    wallMs: () => nowMs,
    store: {
      load: () => {
        if (clockStoreFails) throw new Error('busy');
        return marks;
      },
      save: (next) => {
        marks = next;
      },
    },
  });
  const handle = handleFor(db);
  driver = new PricingStreamDriver({
    client: createPricingStreamClient({ baseUrl: 'https://bc.test', fetch: server.fetch }),
    currentScope: () => ProjectionStore.currentScope(handle),
    openStore: (scope, pause) => new ProjectionStore({ db: handle, pause }, scope),
    pause: () => {
      pauses += 1;
      onPause();
      return Promise.resolve();
    },
    readDeviceToken: () => Promise.resolve(token),
    clock,
    monotonicMs: () => nowMs - startedAt,
    onManifestRead,
    logger,
  });
}

const rows = (sql: string): Record<string, unknown>[] => handleAll(sql);
function handleAll(sql: string): Record<string, unknown>[] {
  const stmt = handleFor(db).prepare(sql) as { all(): Record<string, unknown>[] };
  return stmt.all();
}
const state = (): Record<string, unknown> => rows('SELECT * FROM pricing_sync_state')[0] ?? {};
/** The prices the till would sell from. */
const live = (): unknown =>
  Object.fromEntries(
    rows(
      `SELECT product_id, amount, pricing_revision FROM pricing_segments
       WHERE generation = (SELECT active_generation FROM pricing_sync_state)`,
    ).map((r) => [r['product_id'], [r['amount'], r['pricing_revision']]]),
  );
const acks = (): unknown[] =>
  rows('SELECT status, store_revision, failure_code FROM pricing_ack_queue ORDER BY id').map((r) =>
    Object.values(r),
  );
const tick = (): Promise<string> => driver.runTickOnce();

beforeAll(initMigratedDbTemplate);
beforeEach(() => {
  vi.clearAllMocks();
  db = cloneMigratedDb();
  nowMs = T0;
  token = 'device-token';
  clockStoreFails = false;
  marks = null;
  pauses = 0;
  onPause = () => undefined;
  server = new FakePricingServer(() => nowMs);
  pair(100);
  start();
});
afterEach(() => {
  driver.stop();
  vi.useRealTimers();
  db.close();
});

describe('a first price list', () => {
  it('is downloaded page by page, checked and applied', async () => {
    expect(await tick()).toBe('applied');
    expect(live()).toEqual({ [PRODUCT_A]: ['12.5000', 1], [PRODUCT_B]: ['7.0000', 1] });
    expect(state()).toMatchObject({
      authority: 'pricing',
      applied_revision: 1,
      applied_epoch: 0,
      entry_count: 2,
      applied_at_ms: T0,
      last_check_ms: T0,
      poll_interval_seconds: 300,
      failure_code: null,
    });
    expect(acks()).toEqual([
      ['received', 1, null],
      ['applied', 1, null],
    ]);
    expect(server.count('snapshot')).toBe(2);
  });

  it('is asked for with the device token and the capable header on every request', async () => {
    await tick();
    for (const { headers } of server.requests) {
      expect(headers.get('authorization')).toBe('Bearer device-token');
      expect(headers.get('x-pos-pricing-capable')).toBe('1');
    }
  });

  it('can be empty', async () => {
    server.entries = [];
    expect(await tick()).toBe('applied');
    expect(state()).toMatchObject({ applied_revision: 1, entry_count: 0 });
  });

  it('of thousands of prices is written and checked in steps', async () => {
    const prices = Object.fromEntries(
      Array.from({ length: 4_500 }, (_, i) => [
        `0192f000-0000-7000-8000-${String(i).padStart(12, '0')}`,
        '1.0000',
      ]),
    );
    server.pageSize = 5_000;
    server.publish(1, prices);
    expect(await tick()).toBe('applied');
    expect(pauses).toBeGreaterThanOrEqual(4);
    server.publish(2, { [PRODUCT_A]: '3.0000' });
    expect(await tick()).toBe('applied');
    expect(rows('SELECT COUNT(*) AS n FROM pricing_segments')).toEqual([{ n: 1 }]);
  });
});

describe('a check', () => {
  it('corrects a wrong future check time once the clock was reset', async () => {
    await tick();
    db.run('UPDATE pricing_sync_state SET last_check_ms = ?', [T0 + 365 * 24 * 60 * MINUTE]);
    marks = null;
    start();
    nowMs += MINUTE;
    expect(await tick()).toBe('current');
    expect(state()).toMatchObject({ last_check_ms: nowMs });
  });

  it('that finds nothing new sends the applied tag and renews the check time, also after a restart', async () => {
    await tick();
    nowMs += MINUTE;
    start();
    expect(await tick()).toBe('current');
    expect(server.requests.at(-1)?.headers.get('if-none-match')).toBe('"1.0.pricing.v1"');
    expect(server.count('snapshot')).toBe(2);
    expect(state()).toMatchObject({ last_check_ms: nowMs, applied_at_ms: T0 });
  });

  it('takes over new settings without a new download', async () => {
    await tick();
    server.settings = 'v2';
    server.freshness = {
      offlineMode: 'online_only',
      maxStalenessSeconds: 999_999,
      warnAfterSeconds: 60,
      onlineWindowSeconds: 1,
      pollIntervalSeconds: 60,
      policySource: 'store',
      policyRevisionId: 'p2',
    };
    expect(await tick()).toBe('current');
    expect(state()).toMatchObject({
      offline_mode: 'online_only',
      max_staleness_seconds: 259_200,
      online_window_seconds: 120,
      policy_revision_id: 'p2',
      etag: '"1.0.pricing.v2"',
    });
    expect(server.count('snapshot')).toBe(2);
  });

  it('does not count when the server time is older than trusted time', async () => {
    await tick();
    const real = nowMs;
    server.tamper = (_path, body) =>
      'notModified' in body
        ? new Response(null, {
            status: 304,
            headers: { 'X-Server-Time': new Date(real - 60 * MINUTE).toISOString() },
          })
        : body;
    expect(await tick()).toBe('unavailable');
    expect(state()).toMatchObject({ last_check_ms: T0 });
  });

  it.each([
    ['no answer', () => new Response(null, { status: 503 })],
    ['a 304 with no server time', () => new Response(null, { status: 304 })],
    ['an unreadable body', () => ({ authority: 'pricing' })],
  ])('with %s changes nothing', async (_label, answer) => {
    await tick();
    const before = state();
    server.settings = 'v2';
    server.tamper = answer;
    nowMs += MINUTE;
    expect(await tick()).toBe('unavailable');
    expect(state()).toEqual(before);
  });

  it('does not trust a 304 it did not ask for', async () => {
    server.tamper = () =>
      new Response(null, {
        status: 304,
        headers: { 'X-Server-Time': new Date(nowMs).toISOString() },
      });
    expect(await tick()).toBe('unavailable');
    expect(state()).toMatchObject({ last_check_ms: null });
  });
});

describe('a manifest without a usable tag', () => {
  it('is no answer under `pricing`: the till could apply the list but never switch to it', async () => {
    server.tamper = (_path, body) => Response.json(body);
    expect(await tick()).toBe('unavailable');
    expect(server.count('snapshot')).toBe(0);
    expect(state()).toMatchObject({ authority: null, applied_revision: null });
  });

  it('is fine under `legacy`, which never uses the tag', async () => {
    server.authority = 'legacy';
    server.tamper = (_path, body) => Response.json(body);
    expect(await tick()).toBe('current');
  });
});

describe('under the old prices (`legacy`)', () => {
  it('keeps the authority and the settings, downloads nothing and sends no tag', async () => {
    server.authority = 'legacy';
    expect(await tick()).toBe('current');
    expect(await tick()).toBe('current');
    expect(server.count('snapshot')).toBe(0);
    expect(server.requests.map((r) => r.headers.get('if-none-match'))).toEqual([null, null]);
    expect(state()).toMatchObject({ authority: 'legacy', applied_revision: null, etag: null });
  });

  it('keeps a list applied before a rollback, still checked', async () => {
    await tick();
    server.authority = 'legacy';
    nowMs += MINUTE;
    expect(await tick()).toBe('current');
    expect(state()).toMatchObject({
      authority: 'legacy',
      applied_revision: 1,
      last_check_ms: nowMs,
      etag: null,
    });
    server.publish(2, { [PRODUCT_A]: '1.0000' });
    expect(await tick()).toBe('current');
    expect(live()).toMatchObject({ [PRODUCT_A]: ['12.5000', 1] });
  });

  it('has nothing to do for a Store with no revision', async () => {
    server.revision = null;
    expect(await tick()).toBe('current');
    expect(state()).toMatchObject({ applied_revision: null, last_check_ms: null });
  });
});

describe('a new price list', () => {
  const NEW = { [PRODUCT_A]: '13.0000', [PRODUCT_B]: '8.0000' };
  const OLD_LIVE = { [PRODUCT_A]: ['12.5000', 1], [PRODUCT_B]: ['7.0000', 1] };

  beforeEach(async () => {
    await tick();
    db.run('DELETE FROM pricing_ack_queue');
    nowMs += MINUTE;
    server.publish(2, NEW);
  });

  it('replaces the whole old one, and its failure', async () => {
    server.tamper = (path, body) => (path === 'snapshot' ? { ...body, entries: null } : body);
    expect(await tick()).toBe('failed');
    server.tamper = (_path, body) => body;
    expect(await tick()).toBe('applied');
    expect(live()).toEqual({ [PRODUCT_A]: ['13.0000', 2], [PRODUCT_B]: ['8.0000', 2] });
    expect(rows('SELECT DISTINCT pricing_revision AS r FROM pricing_segments')).toEqual([{ r: 2 }]);
    expect(state()).toMatchObject({
      applied_revision: 2,
      failure_code: null,
      last_check_ms: nowMs,
    });
  });

  it.each<[string, string, (body: Record<string, unknown>, page: number) => unknown]>([
    [
      'a page that does not arrive',
      'transport',
      (b, n) => (n === 2 ? new Response(null, { status: 500 }) : b),
    ],
    ['an unreadable page', 'malformed', (b, n) => (n === 2 ? { ...b, entries: [{}] } : b)],
    [
      'a page of another pair',
      'page_inconsistent',
      (b, n) => (n === 2 ? { ...b, storeRevision: 3 } : b),
    ],
    ['more products than announced', 'page_inconsistent', (b) => ({ ...b, nextPageToken: '0' })],
    [
      'empty pages that go round in a circle',
      'page_inconsistent',
      (b) => ({ ...b, entries: [], nextPageToken: '0' }),
    ],
    [
      'empty pages that never end',
      'page_inconsistent',
      (b, n) => ({ ...b, entries: [], nextPageToken: `p${String(n)}` }),
    ],
    [
      'a price that ends before it begins',
      'invalid_segment',
      (b, n) =>
        n === 2
          ? {
              ...b,
              entries: [
                {
                  ...priceList(2, { [PRODUCT_B]: '8.0000' })[0],
                  segments: [wireSegment({ to: '2026-11-01T00:00:00.000Z' })],
                },
              ],
            }
          : b,
    ],
    [
      'last-page totals that differ from the manifest',
      'hash_mismatch',
      (b, n) => (n === 2 ? { ...b, entryCount: 3 } : b),
    ],
    [
      'a price that was changed on the way',
      'hash_mismatch',
      (b, n) => (n === 1 ? { ...b, entries: priceList(2, { [PRODUCT_A]: '99.0000' }) } : b),
    ],
    ['a missing product', 'hash_mismatch', (b, n) => (n === 2 ? { ...b, entries: [] } : b)],
  ])('is refused for %s: the old list stays whole and in use', async (_label, code, change) => {
    let page = 0;
    server.tamper = (path, body) => (path === 'snapshot' ? change(body, (page += 1)) : body);
    expect(await tick()).toBe('failed');
    expect(live()).toEqual(OLD_LIVE);
    expect(state()).toMatchObject({
      applied_revision: 1,
      last_check_ms: T0,
      failed_revision: 2,
      failure_code: code,
      failed_at_ms: nowMs,
      etag: null,
    });
    expect(acks()).toEqual([['failed', 2, code]]);
  });

  it('is refused when a price breaks a rule, though the hash matches', async () => {
    const [first, second] = priceList(2, NEW);
    server.entries = [
      { ...first, segments: [wireSegment({ amount: '1.2345' })] },
      second,
    ] as typeof server.entries;
    expect(await tick()).toBe('failed');
    expect(state()).toMatchObject({ failure_code: 'invalid_segment', applied_revision: 1 });
    expect(live()).toEqual(OLD_LIVE);
  });

  it('may have an empty page in the middle', async () => {
    server.tamper = (path, body, request) => {
      if (path !== 'snapshot') return body;
      const at = request.query.get('page_token');
      if (at === null) return { ...body, nextPageToken: 'gap' };
      return at === 'gap'
        ? { ...body, entries: [], nextPageToken: '1', contentHash: undefined }
        : body;
    };
    expect(await tick()).toBe('applied');
    expect(server.count('snapshot')).toBe(2 + 3);
    expect(live()).toEqual({ [PRODUCT_A]: ['13.0000', 2], [PRODUCT_B]: ['8.0000', 2] });
  });

  it('is as fresh as the manifest that named it, not as its slow download', async () => {
    const checkedAt = nowMs;
    server.tamper = (path, body) => {
      if (path === 'snapshot') nowMs += MINUTE;
      return body;
    };
    expect(await tick()).toBe('applied');
    expect(state()).toMatchObject({
      last_check_ms: checkedAt,
      applied_at_ms: checkedAt + 2 * MINUTE,
    });
  });

  it('named by a replayed manifest keeps the earlier check time', async () => {
    server.tamper = (path, body) =>
      path === 'manifest'
        ? { ...body, serverTime: new Date(nowMs - 60 * MINUTE).toISOString() }
        : body;
    expect(await tick()).toBe('applied');
    expect(state()).toMatchObject({ applied_revision: 2, last_check_ms: T0 });
  });

  it('of a later time basis replaces the same number, and is asked for by both', async () => {
    server.publish(1, NEW);
    server.epoch = 1;
    expect(await tick()).toBe('applied');
    expect(state()).toMatchObject({ applied_revision: 1, applied_epoch: 1 });
    expect(server.requests.at(-1)?.query.get('epoch')).toBe('1');
    server.epoch = 0;
    expect(await tick()).toBe('failed');
    expect(state()).toMatchObject({ applied_epoch: 1, failure_code: 'downgrade' });
  });

  it('that fails twice is reported once, under a new id, with the latest reason', async () => {
    const id = (): unknown => rows('SELECT id FROM pricing_ack_queue')[0]?.['id'];
    server.tamper = (path, body) =>
      path === 'snapshot' ? new Response(null, { status: 500 }) : body;
    expect(await tick()).toBe('failed');
    const first = id();
    server.tamper = (path, body) => (path === 'snapshot' ? { ...body, entries: null } : body);
    expect(await tick()).toBe('failed');
    expect(acks()).toEqual([['failed', 2, 'malformed']]);
    expect(id()).toBeGreaterThan(first as number);
  });

  it('with a lower number is refused', async () => {
    await tick();
    server.publish(1, NEW);
    expect(await tick()).toBe('failed');
    expect(state()).toMatchObject({ applied_revision: 2, failure_code: 'downgrade' });
  });

  it('with the same number but another content is downloaded again', async () => {
    server.settings = 'v2';
    server.publish(1, NEW);
    expect(await tick()).toBe('applied');
    expect(live()).toMatchObject({ [PRODUCT_A]: ['13.0000', 1] });
  });

  it('that is replaced during the download is dropped for the newer one, with no failure', async () => {
    let page = 0;
    server.tamper = (path, body) => {
      if (path === 'snapshot' && (page += 1) === 1) server.publish(3, { [PRODUCT_B]: '9.0000' });
      return body;
    };
    expect(await tick()).toBe('applied');
    expect(live()).toEqual({ [PRODUCT_B]: ['9.0000', 3] });
    expect(acks()).toEqual([
      ['received', 3, null],
      ['applied', 3, null],
    ]);
  });

  it('that downloads while the clock is repaired is read again, so no old check time is kept', async () => {
    let repairs = 0;
    vi.spyOn(clock, 'repairs', 'get').mockImplementation(() => repairs);
    server.tamper = (path, body) => {
      if (path === 'snapshot') repairs = 1;
      return body;
    };
    expect(await tick()).toBe('applied');
    expect(server.count('manifest')).toBe(1 + 2);
  });

  it('that is replaced every time ends the tick', async () => {
    let revision = 2;
    server.tamper = (path, body) => {
      if (path === 'manifest') server.publish((revision += 1), NEW);
      return body;
    };
    expect(await tick()).toBe('unavailable');
    expect(server.count('manifest')).toBe(1 + 4);
    expect(live()).toEqual(OLD_LIVE);
  });

  it.each(['pricing_segments', 'pricing_ack_queue'])(
    'keeps the old list when writing %s fails',
    async (table) => {
      db.run(
        `CREATE TRIGGER broken BEFORE INSERT ON ${table}
         ${table === 'pricing_ack_queue' ? "WHEN NEW.status = 'applied'" : ''}
         BEGIN SELECT RAISE(ABORT, 'disk'); END`,
      );
      expect(await tick()).toBe('failed');
      expect(live()).toEqual(OLD_LIVE);
      expect(state()).toMatchObject({ applied_revision: 1, failure_code: 'storage' });
      db.run('DROP TRIGGER broken');
      expect(await tick()).toBe('applied');
      expect(live()).toMatchObject({ [PRODUCT_A]: ['13.0000', 2] });
    },
  );

  it('is not mixed with an interrupted download of another list', async () => {
    let page = 0;
    server.tamper = (path, body) => {
      if (path === 'snapshot' && (page += 1) === 2) driver.stop();
      return body;
    };
    expect(await tick()).toBe('skipped');
    expect(live()).toEqual(OLD_LIVE);
    server.tamper = (_path, body) => body;
    server.publish(3, { [PRODUCT_B]: '9.0000' });
    start();
    expect(await tick()).toBe('applied');
    expect(live()).toEqual({ [PRODUCT_B]: ['9.0000', 3] });
  });

  it('is not applied without a trusted time', async () => {
    clockStoreFails = true;
    start();
    expect(await tick()).toBe('unavailable');
    expect(live()).toEqual(OLD_LIVE);
    expect(state()).toMatchObject({ applied_revision: 1, last_check_ms: T0 });
    expect(acks()).toEqual([]);
    expect(server.count('snapshot')).toBe(2);
  });
});

describe('the pairing', () => {
  it('is needed, with a token that may be sent', async () => {
    token = null;
    expect(await tick()).toBe('skipped');
    token = 'device-token';
    db.run('DELETE FROM terminal_assignment');
    expect(await tick()).toBe('skipped');
    expect(server.requests).toHaveLength(0);
  });

  it('that changes during a download ends it: nothing of the old one is applied', async () => {
    server.tamper = (path, body) => {
      if (path === 'snapshot') pair(200);
      return body;
    };
    expect(await tick()).toBe('skipped');
    expect(rows('SELECT * FROM pricing_segments')).toEqual([]);
    expect(acks()).toEqual([]);
  });

  it('that is new starts with no price list, whatever the old one held', async () => {
    await tick();
    pair(200);
    server.tamper = (path, body) =>
      path === 'snapshot' ? new Response(null, { status: 500 }) : body;
    expect(await tick()).toBe('failed');
    expect(state()).toMatchObject({ paired_at: 200, applied_revision: null, last_check_ms: null });
    expect(live()).toEqual({});
    server.tamper = (_path, body) => body;
    expect(await tick()).toBe('applied');
    expect(rows('SELECT DISTINCT generation AS g FROM pricing_segments')).toEqual([{ g: 1 }]);
  });
});

describe('the schedule', () => {
  const settle = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('polls at the served interval, and backs off after failures', async () => {
    await driver.requestTick();
    expect(server.count('manifest')).toBe(1);
    await settle(299_000);
    expect(server.count('manifest')).toBe(1);
    server.tamper = () => new Response(null, { status: 503 });
    await settle(1_000);
    expect(server.count('manifest')).toBe(2);
    for (const [index, delayMs] of [30_000, 60_000, 120_000, 300_000, 300_000].entries()) {
      await settle(delayMs - 1);
      expect(server.count('manifest')).toBe(2 + index);
      await settle(1);
      expect(server.count('manifest')).toBe(3 + index);
    }
  });

  it('keeps the served interval after a restart, when the answer is a 304', async () => {
    server.freshness = {
      offlineMode: 'online_only',
      maxStalenessSeconds: 3_600,
      warnAfterSeconds: 60,
      onlineWindowSeconds: 120,
      pollIntervalSeconds: 60,
      policySource: 'store',
      policyRevisionId: 'p1',
    };
    await driver.requestTick();
    driver.stop();
    start();
    await driver.requestTick();
    expect(server.count('manifest')).toBe(2);
    await settle(60_000);
    expect(server.count('manifest')).toBe(3);
    expect(state()).toMatchObject({ offline_mode: 'online_only' });
  });

  it('runs at once when asked, and once more when asked during a run', async () => {
    void driver.requestTick();
    void driver.requestTick();
    void driver.requestTick();
    await settle(10);
    expect(server.count('manifest')).toBe(2);
    await driver.requestTick();
    expect(server.count('manifest')).toBe(3);
  });

  it('gives an answer from after the call, also when a run is under way', async () => {
    const running = driver.requestTick();
    await driver.checkFresh();
    await running;
    expect(server.count('manifest')).toBe(2);
    await driver.checkFresh();
    expect(server.count('manifest')).toBe(3);
  });

  it('checks again after a run that was failing when the till came back online', async () => {
    const checks = new PriceChecks(() => 0);
    checks.bind(driver);
    server.tamper = () => new Response(null, { status: 503 });
    const dying = driver.requestTick();
    checks.afresh();
    await dying;
    server.tamper = (_path, body) => body;
    await settle(10);
    expect(server.count('manifest')).toBe(2);
    expect(live()).not.toEqual({});
  });

  it('ends with a stop', async () => {
    await driver.requestTick();
    driver.stop();
    await settle(3_600_000);
    await driver.requestTick();
    expect(server.count('manifest')).toBe(1);
  });

  it('goes on after a tick that threw', async () => {
    db.run('ALTER TABLE pricing_sync_state RENAME TO away');
    await driver.requestTick();
    expect(logger.warn).toHaveBeenCalledWith(expect.anything(), 'pricing_stream:tick_failed');
    db.run('ALTER TABLE away RENAME TO pricing_sync_state');
    await settle(30_000);
    expect(live()).not.toEqual({});
  });
});

it('a step of a long write does not run after the stop', async () => {
  server.pageSize = 5_000;
  server.publish(
    1,
    Object.fromEntries(
      Array.from({ length: 2_500 }, (_, i) => [
        `0192f000-0000-7000-8000-${String(i).padStart(12, '0')}`,
        '1.0000',
      ]),
    ),
  );
  onPause = () => {
    driver.stop();
  };
  expect(await tick()).toBe('skipped');
  expect(rows('SELECT COUNT(*) AS n FROM pricing_segments')).toEqual([{ n: 2_000 }]);
  expect(acks()).toEqual([]);
});

describe('telling that a manifest was read', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    onManifestRead.mockReset();
  });

  it('happens after an applied list and after a 304, with the next tick already planned', async () => {
    onManifestRead.mockImplementation(() => {
      expect(vi.getTimerCount()).toBe(1);
    });
    await driver.requestTick();
    await driver.requestTick();
    expect(onManifestRead).toHaveBeenCalledTimes(2);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('does not happen when Backend-Core gave no manifest, nor after an earlier good tick', async () => {
    await driver.requestTick();
    onManifestRead.mockReset();
    server.tamper = () => new Response(null, { status: 503 });
    await driver.requestTick();
    expect(onManifestRead).not.toHaveBeenCalled();
  });

  it('does not happen once the driver is stopped', async () => {
    const running = driver.requestTick();
    driver.stop();
    await running;
    expect(onManifestRead).not.toHaveBeenCalled();
  });

  it('cannot stop the stream when it throws', async () => {
    onManifestRead.mockImplementation(() => {
      throw new Error('busy');
    });
    await driver.requestTick();
    expect(logger.warn).toHaveBeenCalledWith({ error: 'Error' }, 'pricing_stream:announce_failed');
    expect(vi.getTimerCount()).toBe(1);
  });
});
