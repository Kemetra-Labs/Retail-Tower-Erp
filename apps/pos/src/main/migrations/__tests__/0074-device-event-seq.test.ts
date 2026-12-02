/**
 * RT-1636 (`0074_device_event_seq`): the till's per-device event sequence. A seq is issued by a
 * trigger in the same transaction as the enqueue, is strictly increasing, survives a restart, is
 * never reused (also across re-pairing), and a crash between enqueue and commit leaves neither the
 * event nor its seq.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import initSqlJs, { type Database as SqlJsDatabase, type SqlJsStatic } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { MIGRATIONS_DIR } from '../../db/__tests__/__helpers__/migrated-db.js';
import {
  SchemaAheadError,
  bindMigrationsDb,
  readMigrationsFromDisk,
  runMigrations,
} from '../../db/migrate.js';
import {
  freshSalesSyncDb,
  handleFor,
  initSalesSyncSql,
  seedOutbox,
  seedSale,
} from '../../sales-sync/__tests__/__helpers__/sales-sync-fixture.js';

const MIGRATION = '0074_device_event_seq';
const SQL_TEXT = readFileSync(path.join(MIGRATIONS_DIR, `${MIGRATION}.sql`), 'utf8');
const UUID = (n: number): string => `0190f5a2-7b3c-7d4e-8f90-${String(n).padStart(12, '0')}`;

let SQL: SqlJsStatic;
let db: SqlJsDatabase;

beforeAll(async () => {
  SQL = await initSqlJs();
  await initSalesSyncSql();
});

beforeEach(() => {
  db = freshSalesSyncDb();
});

afterEach(() => {
  db.close();
});

type Cell = string | number | null;

function insertVoid(voidId: string, terminalId = 'term-1'): void {
  const row: Record<string, Cell> = {
    void_id: voidId,
    tenant_id: 'tenant-1',
    branch_id: 'branch-1',
    terminal_id: terminalId,
    sale_id: 'sale-1',
    sale_number: 'SN-1',
    external_id: `pos-pulse-void:${UUID(100 + voidId.length * 7 + voidId.charCodeAt(voidId.length - 1))}`,
    approval_id: UUID(2),
    approver_user_id: UUID(3),
    requester_user_id: UUID(4),
    requester_operator_id: 'op-1',
    requester_display_name: 'Rana',
    operator_session_id: 'sess-1',
    approval_policy_version: 'rt114-2026-10-07',
    approved_at: '2026-06-07T10:05:00.000Z',
    business_date: '2026-06-07',
    amount_minor: 1500,
    cash_minor: 1500,
    currency_code: 'EGP',
    state: 'pending',
    requested_at: '2026-06-07T10:06:00.000Z',
    updated_at: '2026-06-07T10:06:00.000Z',
  };
  const keys = Object.keys(row);
  db.run(
    `INSERT INTO sale_void_journal (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
    Object.values(row),
  );
}

function insertReturn(returnId: string, terminalId = 'term-1'): void {
  db.run(
    `INSERT INTO return_journal (
       return_id, external_id, tenant_id, branch_id, terminal_id,
       sale_id, sale_number, server_sale_ref, operator_id, operator_session_id,
       currency_code, quoted_total_minor, request_body_json, state, attempt_count,
       created_at, updated_at
     ) VALUES (?, ?, 'tenant-1', 'branch-1', ?, 'sale-1', 'SN-1', ?, 'op-1', 'sess-1',
       'EGP', 1500, '{}', 'pending', 0, '2026-06-07T10:07:00.000Z', '2026-06-07T10:07:00.000Z')`,
    [
      returnId,
      `pos-pulse-return:${UUID(200 + returnId.charCodeAt(returnId.length - 1))}`,
      terminalId,
      UUID(9),
    ],
  );
}

function seqs(target: SqlJsDatabase = db): Array<[number, string, string, string]> {
  const res = target.exec(
    'SELECT device_seq, event_kind, event_id, terminal_id FROM device_event_seqs ORDER BY device_seq',
  );
  return (res[0]?.values ?? []) as Array<[number, string, string, string]>;
}

function enqueueSale(saleId: string, terminalId = 'term-1'): void {
  seedSale(db, { sale_id: saleId });
  seedOutbox(db, { sale_id: saleId, terminal_id: terminalId });
}

describe('0074_device_event_seq', () => {
  it('has a unique number that sorts after 0073 and documents §A2 + rollback', () => {
    const names = readdirSync(MIGRATIONS_DIR).filter((f) => f.startsWith('0074_'));
    expect(names).toEqual([`${MIGRATION}.sql`]);
    expect(SQL_TEXT).toContain('RT-1636');
    expect(SQL_TEXT).toContain('§A2');
    expect(SQL_TEXT).toContain('Rollback');
    expect(SQL_TEXT).toContain('SchemaAheadError');
  });

  it('is additive only: three new tables, empty, and no change to an existing table', () => {
    const statements = SQL_TEXT.split(/\r?\n/u)
      .filter((line) => !line.trimStart().startsWith('--'))
      .join(' ');
    expect(statements).not.toMatch(/ALTER TABLE|DROP TABLE|DELETE FROM|UPDATE \w+ SET/i);
    expect(SQL_TEXT.match(/CREATE TABLE IF NOT EXISTS /g)).toHaveLength(3);
    expect(db.exec('SELECT COUNT(*) FROM device_event_seqs')[0]?.values[0]?.[0]).toBe(0);
    expect(db.exec('SELECT COUNT(*) FROM device_seq_gates')[0]?.values[0]?.[0]).toBe(0);
    expect(db.exec('SELECT COUNT(*) FROM device_seq_sends')[0]?.values[0]?.[0]).toBe(0);
  });

  it('numbers every sale, void and return in enqueue order with one strictly increasing seq', () => {
    enqueueSale('sale-1');
    insertVoid('void-1');
    insertReturn('ret-1');
    enqueueSale('sale-2');
    expect(seqs()).toEqual([
      [1, 'sale', 'sale-1', 'term-1'],
      [2, 'void', 'void-1', 'term-1'],
      [3, 'return', 'ret-1', 'term-1'],
      [4, 'sale', 'sale-2', 'term-1'],
    ]);
  });

  it('a crash between enqueue and commit leaves neither the event nor its seq, and no gap', () => {
    enqueueSale('sale-1');
    seedSale(db, { sale_id: 'sale-2' });
    db.run('BEGIN');
    seedOutbox(db, { sale_id: 'sale-2' });
    insertVoid('void-1');
    // The process dies before COMMIT: the open transaction is rolled back.
    db.run('ROLLBACK');
    expect(
      db.exec("SELECT COUNT(*) FROM sale_sync_outbox WHERE sale_id = 'sale-2'")[0]?.values[0]?.[0],
    ).toBe(0);
    expect(seqs()).toEqual([[1, 'sale', 'sale-1', 'term-1']]);
    // The next event takes the next number: nothing was skipped, nothing is reused.
    seedOutbox(db, { sale_id: 'sale-2' });
    expect(seqs().map((r) => r[0])).toEqual([1, 2]);
  });

  it('survives a restart and is never reused, also after re-pairing to a new terminal', () => {
    enqueueSale('sale-1');
    enqueueSale('sale-2');
    // Restart: the database file is reopened.
    const reopened = new SQL.Database(db.export());
    db.close();
    db = reopened;
    db.exec('PRAGMA foreign_keys = ON;');
    // Re-pairing: a new terminal id; the counter continues, never restarting at 1.
    enqueueSale('sale-3', 'term-2');
    insertVoid('void-1', 'term-2');
    expect(seqs()).toEqual([
      [1, 'sale', 'sale-1', 'term-1'],
      [2, 'sale', 'sale-2', 'term-1'],
      [3, 'sale', 'sale-3', 'term-2'],
      [4, 'void', 'void-1', 'term-2'],
    ]);
  });

  it('refuses to change or delete an issued seq, and refuses a second seq for one event', () => {
    enqueueSale('sale-1');
    expect(() => db.run('UPDATE device_event_seqs SET device_seq = 9')).toThrow(/immutable/);
    expect(() => db.run('DELETE FROM device_event_seqs')).toThrow(/append-only/);
    expect(() =>
      db.run(
        "INSERT INTO device_event_seqs (event_kind, event_id, terminal_id, issued_at) VALUES ('sale', 'sale-1', 'term-1', 'x')",
      ),
    ).toThrow(/UNIQUE/);
  });

  it('upgrades a populated pre-0074 database: earlier events have no seq', () => {
    const fresh = new SQL.Database();
    fresh.exec('PRAGMA foreign_keys = ON;');
    const all = readMigrationsFromDisk(MIGRATIONS_DIR);
    runMigrations({
      db: bindMigrationsDb(handleFor(fresh)),
      files: all.filter((f) => f.name < MIGRATION),
    });
    seedSale(fresh, { sale_id: 'legacy' });
    seedOutbox(fresh, { sale_id: 'legacy' });
    runMigrations({
      db: bindMigrationsDb(handleFor(fresh)),
      files: all.filter((f) => f.name <= MIGRATION),
    });
    expect(seqs(fresh)).toEqual([]);
    fresh.close();
  });

  it('an older build refuses a database with 0074 applied (SchemaAheadError)', () => {
    const fresh = new SQL.Database();
    fresh.exec('PRAGMA foreign_keys = ON;');
    const all = readMigrationsFromDisk(MIGRATIONS_DIR);
    runMigrations({
      db: bindMigrationsDb(handleFor(fresh)),
      files: all.filter((f) => f.name <= MIGRATION),
    });
    expect(() => {
      runMigrations({
        db: bindMigrationsDb(handleFor(fresh)),
        files: all.filter((f) => f.name < MIGRATION),
      });
    }).toThrow(SchemaAheadError);
    fresh.close();
  });
});
