// @vitest-environment node
/**
 * RTV-158 — the unsent-sales copy and its reader, on real SQLite files with
 * every migration applied. Node's built-in `node:sqlite` stands in for
 * better-sqlite3 (whose binary is built for Electron's ABI); its `backup` is the
 * same SQLite online backup.
 */
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DatabaseHandle } from '../client.js';
import {
  MIN_FREE_BYTES_AFTER_COPY,
  UNSENT_COPY_PREFIX,
  bindOnlineBackup,
  createUnsentSalesCopier,
  type UnsentSalesCopierDeps,
} from '../unsent-sales-copy.js';
import { MIGRATIONS_DIR } from './__helpers__/migrated-db.js';

const { DatabaseSync, backup } = process.getBuiltinModule('node:sqlite');
const SCRIPT = fileURLToPath(new URL('../../../../scripts/read-unsent-sales.mjs', import.meta.url));

let dir: string;
let dbPath: string;
let backupsDir: string;
let db: DatabaseSyncType;
let seq: number;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'unsent-copy-test-'));
  dbPath = path.join(dir, 'pos-pulse.db');
  backupsDir = path.join(dir, 'backups');
  seq = 0;
  db = openLive(dbPath);
});

afterEach(() => {
  if (db.isOpen) db.close();
  rmSync(dir, { recursive: true, force: true });
});

function openLive(file: string): DatabaseSyncType {
  const live = new DatabaseSync(file);
  live.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  for (const name of readdirSync(MIGRATIONS_DIR).sort()) {
    if (name.endsWith('.sql')) live.exec(readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8'));
  }
  return live;
}

function handle(): DatabaseHandle {
  return {
    prepare: (sql: string) => db.prepare(sql),
    exec: (sql: string) => {
      db.exec(sql);
    },
    pragma: (sql: string) => Object.values(db.prepare(`PRAGMA ${sql}`).get() ?? {})[0],
  } as unknown as DatabaseHandle;
}

function addSale(id: string, padding = ''): void {
  seq += 1;
  const at = `2026-12-01T10:00:${String(seq % 60).padStart(2, '0')}.000Z`;
  const lines = JSON.stringify([
    {
      display_name: `Item ${id}${padding}`,
      quantity: 2,
      unit_price_minor: 500,
      line_subtotal_minor: 1000,
    },
  ]);
  const tenders = JSON.stringify([{ tender_type: 'cash', amount_applied_minor: 1140 }]);
  db.prepare(
    `INSERT INTO sales (sale_id, sale_number, receipt_number, envelope_handoff_action_id,
       payment_attempt_id, envelope_cart_id, tenant_id, branch_id, terminal_id, terminal_label,
       selling_operator_id, selling_operator_display_name, selling_operator_session_id,
       subtotal_minor, total_tax_minor, total_change_due_minor, tender_lines_summary_json,
       settled_at, finalized_at, tenant_tax_registration_id, branch_name, branch_address,
       local_calendar_day, lines_json)
     VALUES (?, ?, ?, ?, 'p', 'c', 't', 'b', 'term', 'T1', 'op', 'Cashier', 's',
       1000, 140, 0, ?, ?, ?, 'tax', 'br', 'addr', '2026-12-01', ?)`,
  ).run(id, `T1-${id}`, `R-${id}`, `h-${id}`, tenders, at, at, lines);
  db.prepare(
    `INSERT INTO sale_sync_outbox (outbox_row_id, sale_id, envelope_handoff_action_id,
       tenant_id, branch_id, terminal_id, state, enqueued_at)
     VALUES (?, ?, ?, 't', 'b', 'term', 'pending', ?)`,
  ).run(`o-${id}`, id, `h-${id}`, at);
}

function setState(id: string, status: 'synced' | 'dead_letter'): void {
  db.prepare(
    `INSERT OR REPLACE INTO sale_sync_state
       (sale_id, tenant_id, branch_id, sync_status, created_at, updated_at)
     VALUES (?, 't', 'b', ?, 'now', 'now')`,
  ).run(id, status);
}

function copier(over: Partial<UnsentSalesCopierDeps> = {}) {
  let tick = 0;
  const logger = { info: vi.fn(), warn: vi.fn() };
  const instance = createUnsentSalesCopier({
    db: handle(),
    backup: (target) => backup(db, target),
    backupsDir,
    now: () => new Date(Date.UTC(2026, 11, 1, 12, 0, tick++)),
    logger,
    freeBytes: () => Number.MAX_SAFE_INTEGER,
    ...over,
  });
  return { ...instance, logger };
}

/** The n-th copy, oldest first (-1: the newest); fails if there is none. */
function copyAt(n = 0): string {
  const file = copies().at(n);
  if (file === undefined) throw new Error('no copy');
  return file;
}

const copies = (): string[] =>
  existsSync(backupsDir)
    ? readdirSync(backupsDir)
        .filter((n) => n.startsWith(UNSENT_COPY_PREFIX))
        .sort()
        .map((n) => path.join(backupsDir, n))
    : [];

function readUnsent(...files: string[]) {
  const run = spawnSync(process.execPath, [SCRIPT, '--json', ...files], { encoding: 'utf8' });
  const out = JSON.parse(run.stdout) as {
    unsent: { saleId: string; status: string; void: string | null; saleNumber: string }[];
    problems: string[];
  };
  return { status: run.status, ...out, ids: out.unsent.map((s) => s.saleId) };
}

describe('createUnsentSalesCopier', () => {
  it('copies nothing while no sale is unsent', async () => {
    addSale('a');
    setState('a', 'synced');
    await expect(copier().run()).resolves.toBe('nothing_unsent');
    expect(copies()).toEqual([]);
  });

  it('writes a consistent copy, and another only when a new sale is not in it', async () => {
    addSale('a');
    const c = copier();
    await expect(c.run()).resolves.toBe('copied');
    await expect(c.run()).resolves.toBe('up_to_date');
    addSale('b');
    await expect(c.run()).resolves.toBe('copied');

    const newest = copyAt(-1);
    const copy = new DatabaseSync(newest, { readOnly: true });
    expect(copy.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    copy.close();
    expect(readUnsent(newest).ids).toEqual(['a', 'b']);
  });

  it('includes sales made while the copy is running, or copies them next time', async () => {
    for (let i = 0; i < 200; i++) addSale(`s${String(i)}`, 'x'.repeat(2000));
    let added = false;
    const c = copier({
      backup: (target) => {
        return backup(db, target, {
          rate: 1,
          progress: () => {
            if (!added) addSale('late');
            added = true;
          },
        });
      },
    });
    await c.run();
    // The marker was read before the copy, so the late sale triggers one more.
    await expect(c.run()).resolves.toBe('copied');
    expect(readUnsent(copyAt(-1)).ids).toContain('late');
  });

  it('keeps two copies, and removes all of them once every sale is sent', async () => {
    const c = copier();
    for (const id of ['a', 'b', 'c']) {
      addSale(id);
      await c.run();
    }
    expect(copies()).toHaveLength(2);
    for (const id of ['a', 'b', 'c']) setState(id, 'synced');
    await expect(c.run()).resolves.toBe('nothing_unsent');
    expect(copies()).toEqual([]);
  });

  it('keeps a copy holding sales the live database no longer has', async () => {
    addSale('lost');
    await copier().run();
    const kept = copyAt();

    // The database is replaced by a fresh one (damaged file removed, till re-paired).
    db.close();
    rmSync(dbPath);
    db = openLive(dbPath);
    const c = copier({ now: () => new Date(Date.UTC(2027, 0, 1, 0, 0, seq)) });
    await expect(c.run()).resolves.toBe('nothing_unsent');
    expect(copies()).toEqual([kept]);
    for (const id of ['a', 'b', 'c']) {
      addSale(id);
      await c.run();
    }
    expect(copies()).toContain(kept);
    expect(copies()).toHaveLength(3);
  });

  it('keeps a copy it cannot check', async () => {
    addSale('a');
    const broken = path.join(backupsDir, `${UNSENT_COPY_PREFIX}2000.db`);
    const c = copier();
    await c.run();
    writeFileSync(broken, 'not a database');
    setState('a', 'synced');
    await c.run();
    expect(copies()).toEqual([broken]);
    expect(c.logger.warn).toHaveBeenCalledWith(expect.anything(), 'db:unsent-copy:unchecked');
  });

  it('keeps the good copy when the live database has a damaged page', async () => {
    for (let i = 0; i < 60; i++) addSale(`s${String(i)}`, 'x'.repeat(1500));
    const c = copier();
    await c.run();
    const good = copyAt();
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    const at = readFileSync(dbPath).indexOf('Item s20x');
    const fd = openSync(dbPath, 'r+');
    writeSync(fd, Buffer.alloc(16, 0xa5), 0, 16, Math.floor(at / 4096) * 4096);
    closeSync(fd);
    db = new DatabaseSync(dbPath);

    for (const id of ['n1', 'n2', 'n3']) {
      addSale(id);
      await expect(c.run()).resolves.toBe('copied');
    }
    expect(copies()).toContain(good);
    // The good copy plus one damaged copy holding the newest sales.
    expect(copies()).toHaveLength(2);
    expect(copyAt(-1)).toMatch(/-damaged\.db$/);
    expect(c.logger.warn).toHaveBeenCalledWith(expect.anything(), 'db:unsent-copy:damaged');
    expect(readUnsent(good, copyAt(-1)).ids).toContain('s20');
  });

  it('keeps the newest copy when the till clock moves backwards', async () => {
    let year = 2027;
    const c = copier({ now: () => new Date(Date.UTC(year, 5, 1)) });
    addSale('a');
    await c.run();
    addSale('b');
    await c.run();
    year = 2026;
    addSale('c');
    await c.run();
    expect(copies()).toHaveLength(2);
    expect(readUnsent(copyAt(-1)).ids).toContain('c');
  });

  it('skips the copy on a low disk and leaves selling untouched', async () => {
    addSale('a');
    const c = copier({ freeBytes: () => MIN_FREE_BYTES_AFTER_COPY });
    await expect(c.run()).resolves.toBe('low_disk');
    await c.run();
    expect(copies()).toEqual([]);
    expect(c.logger.warn).toHaveBeenCalledTimes(1);
    addSale('b');
    expect(db.prepare('SELECT COUNT(*) AS n FROM sales').get()).toEqual({ n: 2 });
  });

  it('a disk that fills mid-copy leaves no partial file and keeps the last good copy', async () => {
    addSale('a');
    let full = false;
    const c = copier({
      backup: (target) => {
        if (!full) return backup(db, target);
        writeFileSync(target, 'half');
        return Promise.reject(Object.assign(new Error('disk'), { code: 'SQLITE_FULL' }));
      },
    });
    await c.run();
    const good = copies();
    full = true;
    addSale('b');
    await expect(c.run()).resolves.toBe('failed');
    expect(copies()).toEqual(good);
    expect(c.logger.warn).toHaveBeenCalledWith(
      { code: 'SQLITE_FULL' },
      'db:unsent-copy:failed:SQLITE_FULL',
    );
  });

  it('runs one copy at a time and nothing after stop', async () => {
    addSale('a');
    const c = copier();
    const first = c.run();
    await expect(c.run()).resolves.toBe('busy');
    await first;
    c.stop();
    await expect(c.run()).resolves.toBe('stopped');
  });

  it('stop during a copy ends it without a partial file', async () => {
    addSale('a');
    const c = copier({
      backup: () => {
        c.stop();
        return Promise.reject(new Error('aborted'));
      },
    });
    await expect(c.run()).resolves.toBe('stopped');
    expect(copies()).toEqual([]);
  });

  it('removes a partial file left by a crash', async () => {
    addSale('a');
    const c = copier();
    await c.run();
    const stray = path.join(backupsDir, `${UNSENT_COPY_PREFIX}x.db.partial`);
    writeFileSync(stray, 'half');
    addSale('b');
    await c.run();
    expect(existsSync(stray)).toBe(false);
  });
});

describe('bindOnlineBackup', () => {
  it('asks for a few pages per turn and aborts when told to', async () => {
    let aborted = false;
    let progress: ((info: { remainingPages: number }) => number) | undefined;
    const fake = {
      backup: (_target: string, options: { progress: typeof progress }) => {
        progress = options.progress;
        return Promise.resolve();
      },
    } as unknown as DatabaseHandle;
    await bindOnlineBackup(fake)('t', () => aborted);
    expect(progress?.({ remainingPages: 10 })).toBe(100);
    aborted = true;
    expect(() => progress?.({ remainingPages: 10 })).toThrow('aborted');
  });
});

describe('read-unsent-sales', () => {
  it('lists number, time, lines, amounts and payment, and marks refused sales', async () => {
    addSale('a');
    addSale('b');
    setState('b', 'dead_letter');
    addSale('w');
    db.prepare(`UPDATE sales SET tender_lines_summary_json = ? WHERE sale_id = 'w'`).run(
      JSON.stringify([
        {
          tender_type: 'external_card_terminal',
          external_method: 'mobile_wallet',
          amount_applied_minor: 1140,
        },
      ]),
    );
    await copier().run();
    const copy = copyAt();
    const before = readFileSync(copy);
    const listed = readUnsent(copy);
    expect(listed.status).toBe(0);
    expect(listed.unsent.map((s) => [s.saleNumber, s.status])).toEqual([
      ['T1-a', 'not sent'],
      ['T1-b', 'refused by the server'],
      ['T1-w', 'not sent'],
    ]);
    const text = spawnSync(process.execPath, [SCRIPT, copy], { encoding: 'utf8' }).stdout;
    expect(text).toContain('2 x Item a @ 5.00 = 10.00');
    expect(text).toContain('paid 11.40 by cash');
    // RTV-170: the wallet is named, not the card machine it is stored under.
    expect(text).toContain('paid 11.40 by mobile_wallet');
    // The reader writes nothing, not even a journal beside the file.
    expect(readFileSync(copy).equals(before)).toBe(true);
    expect(readdirSync(backupsDir)).toEqual([path.basename(copy)]);
  });

  it('a damaged main file plus a good copy lists every unsent sale', async () => {
    for (let i = 0; i < 40; i++) addSale(`s${String(i)}`, 'x'.repeat(1500));
    setState('s0', 'synced');
    await copier().run();
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    // Overwrite a stretch of pages in the middle of the live file.
    const size = statSync(dbPath).size;
    const fd = openSync(dbPath, 'r+');
    writeSync(fd, Buffer.alloc(32 * 1024, 0xa5), 0, 32 * 1024, Math.floor(size / 2));
    closeSync(fd);

    const listed = readUnsent(dbPath, copyAt());
    expect(listed.ids.sort()).toEqual(
      Array.from({ length: 39 }, (_, i) => `s${String(i + 1)}`).sort(),
    );
  });

  it('reads what it can of a damaged file alone and says it is incomplete', () => {
    for (let i = 0; i < 200; i++) addSale(`s${String(i)}`, 'x'.repeat(1500));
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    // Zero the header of the page holding one sale's lines.
    const at = readFileSync(dbPath).indexOf('Item s100x');
    expect(at).toBeGreaterThan(0);
    const fd = openSync(dbPath, 'r+');
    writeSync(fd, Buffer.alloc(16, 0xa5), 0, 16, Math.floor(at / 4096) * 4096);
    closeSync(fd);

    const listed = readUnsent(dbPath);
    expect(listed.status).toBe(1);
    expect(listed.problems.length).toBeGreaterThan(0);
    expect(listed.ids.length).toBeGreaterThan(0);
  });

  it('a sale any file records as sent is not listed, and a void is marked', async () => {
    addSale('a');
    addSale('b');
    await copier().run();
    setState('a', 'synced');
    db.prepare(
      `INSERT INTO sale_void_journal (void_id, tenant_id, branch_id, terminal_id, sale_id,
         sale_number, external_id, approval_id, approver_user_id, requester_user_id,
         requester_operator_id, requester_display_name, operator_session_id,
         approval_policy_version, approved_at, business_date, amount_minor, cash_minor,
         currency_code, state, requested_at, updated_at)
       VALUES ('v', 't', 'b', 'term', 'b', 'T1-b', ?, ?, ?, ?, 'op', 'n', 's', '1', 'now',
         '2026-12-01', 1140, 1140, 'EGP', 'pending', 'now', 'now')`,
    ).run(
      `pos-pulse-void:${'a'.repeat(36)}`,
      'a'.repeat(32) + '----',
      'b'.repeat(32) + '----',
      'c'.repeat(32) + '----',
    );
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');

    const listed = readUnsent(dbPath, copyAt());
    expect(listed.ids).toEqual(['b']);
    expect(listed.unsent[0]?.void).toBe('requested, not confirmed');
  });

  it('reports a file it cannot read, and usage', () => {
    db.close();
    const junk = path.join(dir, 'junk.db');
    writeFileSync(junk, 'junk');
    const listed = readUnsent(junk);
    expect(listed.status).toBe(2);
    expect(listed.problems).toHaveLength(1);
    expect(spawnSync(process.execPath, [SCRIPT]).status).toBe(2);
  });
});
