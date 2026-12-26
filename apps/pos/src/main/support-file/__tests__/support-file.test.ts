import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createLogger, waitForLogDrain } from '../../logging/logger.js';
import { buildSupportFile, type SupportFacts } from '../build-support-file.js';
import { filterLogLine } from '../log-filter.js';
import { saveSupportFile } from '../save-support-file.js';
import { registerSupportFileHandlers } from '../support-file-ipc.js';

const NOW = new Date('2026-12-26T07:04:20.000Z');
const SALE_ID = '0b9f2f43-2f8e-4c55-9a63-6b1b2a0a8a11';

/** Values that must never reach the file, wherever a log line carries them. */
const SECRETS = [
  '4821',
  'Ahmed Hassan',
  'VCH-99-QX7',
  'SAVE20OFF',
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
  'dp2_live_9f8e7d6c5b4a',
  '01012345678',
  'jane@example.com',
  'Panadol Extra x2',
  'SUMMERSALE',
];

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'support-file-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const facts: SupportFacts = {
  app_version: () => '0.1.8',
  windows_version: () => 'Windows 11 Pro 10.0.26100',
  free_disk_bytes: () => 5_000_000,
  tenant_id: () => 't-1',
  branch_id: () => 'b-1',
  terminal_id: () => 'x-1',
  database_version: () => '0085_something.sql',
  sales_waiting: () => 3,
  sales_refused: () => 0,
  sales_held_previous_pairing: () => 0,
  oldest_waiting_sale_at: () => '2026-12-26T06:04:20.000Z',
  last_server_contact_at: () => null,
  printer: () => 'XP-80C',
};

const line = (extra: Record<string, unknown>): string =>
  JSON.stringify({
    level: 'warn',
    time: '2026-12-26T07:00:00.000Z',
    process: 'main',
    app_version: '0.1.8',
    ...extra,
  });

const summaryOf = (file: string): Record<string, unknown> =>
  JSON.parse(file.slice(file.indexOf('{'), file.indexOf('\n\n--- logs'))) as Record<
    string,
    unknown
  >;

describe('support file contents', () => {
  it('writes exactly the fixed list of facts', async () => {
    const file = await buildSupportFile({ facts, logsDir: dir, now: NOW });
    expect(Object.keys(summaryOf(file))).toEqual([
      'generated_at',
      'app_version',
      'windows_version',
      'tenant_id',
      'branch_id',
      'terminal_id',
      'database_version',
      'free_disk_bytes',
      'sales_waiting',
      'sales_refused',
      'sales_held_previous_pairing',
      'oldest_waiting_sale_at',
      'last_server_contact_at',
      'printer',
      'startup_failure',
      'oldest_waiting_sale_age_minutes',
    ]);
    expect(summaryOf(file)['oldest_waiting_sale_age_minutes']).toBe(60);
  });

  it('gives null for a fact that cannot be read, and still builds', async () => {
    const broken = () => {
      throw new Error('database is closed');
    };
    const file = await buildSupportFile({
      facts: { ...facts, database_version: broken, sales_waiting: broken },
      logsDir: path.join(dir, 'missing'),
      now: NOW,
    });
    expect(summaryOf(file)).toMatchObject({ database_version: null, sales_waiting: null });
  });

  it('keeps planted secrets out, whatever field carries them', async () => {
    const keys = [
      'msg',
      'path',
      'method',
      'worker',
      'detail',
      'event',
      'reason',
      'code',
      'status',
      'error',
      'state',
      'sale_id',
      'count',
      'pin',
      'cashier_name',
      'voucher_code',
      'lines',
      'payload',
      'response',
    ];
    const planted = SECRETS.flatMap((secret) => [
      ...keys.map((key) => line({ [key]: secret })),
      line({ err: { type: secret, code: secret, message: secret, stack: secret } }),
      line({ audit: { operator: secret } }),
      `not json ${secret}`,
    ]);
    writeFileSync(path.join(dir, 'main-.20261226.1.log'), planted.join('\n'));
    const file = await buildSupportFile({ facts, logsDir: dir, now: NOW });
    for (const secret of SECRETS) expect(file).not.toContain(secret);
  });

  it('keeps the useful parts of a log line', () => {
    const safe = filterLogLine(
      line({
        msg: 'sale_sync:dependency_failure',
        sale_id: SALE_ID,
        status: 503,
        err: { type: 'SqliteError', code: 'SQLITE_FULL', message: 'disk is full' },
      }),
    );
    expect(JSON.parse(safe ?? '{}')).toEqual({
      time: '2026-12-26T07:00:00.000Z',
      level: 'warn',
      process: 'main',
      app_version: '0.1.8',
      msg: 'sale_sync:dependency_failure',
      sale_id: SALE_ID,
      status: 503,
      err: { type: 'SqliteError', code: 'SQLITE_FULL' },
    });
  });

  it('keeps a request route with its ids removed', () => {
    const safe = filterLogLine(
      line({
        msg: 'backend:request',
        method: 'POST',
        path: `/api/pos/v1/sale-voids/${SALE_ID}/pay-out?pin=4821`,
        duration_ms: 1234,
      }),
    );
    expect(JSON.parse(safe ?? '{}')).toMatchObject({
      method: 'POST',
      path: '/api/pos/v1/sale-voids/:id/pay-out',
      duration_ms: 1234,
    });
  });

  it('reads the files the real logger writes, main and renderer in time order', async () => {
    for (const [name, event] of [
      ['main', 'first_thing'],
      ['renderer', 'second_thing'],
      ['main', 'third_thing'],
    ] as const) {
      const logger = await createLogger({ process: name, appVersion: '0.1.8', logsDir: dir });
      logger.info(event);
      await waitForLogDrain(logger, 500);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const file = await buildSupportFile({ facts, logsDir: dir, now: NOW });
    const at = ['first_thing', 'second_thing', 'third_thing'].map((event) => file.indexOf(event));
    expect(at.every((index) => index > 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it('keeps the newest lines within the size limit, reading only its own log files', async () => {
    const many = (from: number): string =>
      Array.from({ length: 2000 }, (_, i) => line({ msg: 'tick', count: from + i })).join('\n');
    writeFileSync(path.join(dir, 'main-.20261225.1.log'), many(0));
    writeFileSync(path.join(dir, 'main-.20261226.1.log'), many(10_000));
    writeFileSync(path.join(dir, 'other.log'), line({ msg: 'not_ours' }));
    const file = await buildSupportFile({ facts, logsDir: dir, now: NOW, maxBytes: 20_000 });
    expect(Buffer.byteLength(file)).toBeLessThanOrEqual(20_000);
    expect(file).toContain('"count":11999');
    expect(file).not.toContain('"count":10000,');
    expect(file).not.toContain('not_ours');
  });
});

describe('saving', () => {
  const build = (): Promise<string> => Promise.resolve('contents');
  const now = (): Date => NOW;

  it('writes one file where the save window says', async () => {
    const target = path.join(dir, 'out.txt');
    const choosePath = vi.fn(() => Promise.resolve(target));
    await expect(saveSupportFile({ choosePath, build, now })).resolves.toEqual({ kind: 'saved' });
    expect(choosePath).toHaveBeenCalledWith('till-support-20261226-070420.txt');
    expect(readFileSync(target, 'utf8')).toBe('contents');
    expect(readdirSync(dir)).toEqual(['out.txt']);
  });

  it('writes nothing when the save window is closed', async () => {
    const write = vi.fn(() => Promise.resolve());
    await expect(
      saveSupportFile({ choosePath: () => Promise.resolve(null), build, now, write }),
    ).resolves.toEqual({ kind: 'cancelled' });
    expect(write).not.toHaveBeenCalled();
  });

  it('writes nothing when the manager is gone by the time the window closes', async () => {
    const write = vi.fn(() => Promise.resolve());
    await expect(
      saveSupportFile({
        choosePath: () => Promise.resolve('x'),
        build,
        now,
        write,
        stillAllowed: () => false,
      }),
    ).resolves.toEqual({ kind: 'refused', reason: 'not_allowed' });
    expect(write).not.toHaveBeenCalled();
  });

  it.each([
    ['ENOSPC', 'disk_full'],
    ['EROFS', 'not_writable'],
    ['EACCES', 'not_writable'],
    ['EIO', 'failed'],
  ])('answers %s with %s', async (code, reason) => {
    const write = () => Promise.reject(Object.assign(new Error('write'), { code }));
    await expect(
      saveSupportFile({ choosePath: () => Promise.resolve('x'), build, now, write }),
    ).resolves.toEqual({ kind: 'refused', reason });
  });

  it('leaves no half file when the folder refuses the write', async () => {
    const target = path.join(dir, 'no-such-folder', 'out.txt');
    const result = await saveSupportFile({
      choosePath: () => Promise.resolve(target),
      build,
      now,
    });
    expect(result.kind).toBe('refused');
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('supportFile:save', () => {
  function register(isAllowed: () => boolean, save = vi.fn()) {
    let handler: (() => Promise<unknown>) | undefined;
    registerSupportFileHandlers(
      {
        handle: (_channel, fn) => {
          handler = () => Promise.resolve(fn({} as never));
        },
      },
      { isAllowed, save, logger: { info: vi.fn(), warn: vi.fn() } },
    );
    return { call: () => handler?.(), save };
  }

  it('refuses a cashier before any window opens', async () => {
    const { call, save } = register(() => false);
    await expect(call()).resolves.toEqual({ kind: 'refused', reason: 'not_allowed' });
    expect(save).not.toHaveBeenCalled();
  });

  it('opens one save window at a time', async () => {
    let finish: (value: { kind: 'cancelled' }) => void = () => undefined;
    const save = vi.fn(
      () =>
        new Promise<{ kind: 'cancelled' }>((resolve) => {
          finish = resolve;
        }),
    );
    const { call } = register(() => true, save);
    const first = call();
    await expect(call()).resolves.toEqual({ kind: 'refused', reason: 'busy' });
    finish({ kind: 'cancelled' });
    await expect(first).resolves.toEqual({ kind: 'cancelled' });
  });
});
