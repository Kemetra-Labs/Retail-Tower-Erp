/**
 * RTV-152 (`0085_return_journal_sale_elsewhere`, [GATED: migration]) — the rebuild keeps every row,
 * index and trigger of `return_journal`, and drops only the key to the local `sales` table.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import initSqlJs, { type Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { MIGRATIONS_DIR } from '../../db/__tests__/__helpers__/migrated-db.js';
import { seedSale } from '../../sales-sync/__tests__/__helpers__/sales-sync-fixture.js';

const MIGRATION = '0085_return_journal_sale_elsewhere';
const read = (name: string): string => readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8');
const SQL_TEXT = read(`${MIGRATION}.sql`);

const SERVER_REF = '0190f5a2-7b3c-7d4e-8f90-a1b2c3d4e5f6';
const LINE_REF = '0190f5a2-7b3c-7d4e-8f90-00000000000a';

let before: Uint8Array;
let db: SqlJsDatabase;
let SQL: Awaited<ReturnType<typeof initSqlJs>>;

beforeAll(async () => {
  SQL = await initSqlJs();
  const base = new SQL.Database();
  base.exec('PRAGMA foreign_keys = ON;');
  for (const name of readdirSync(MIGRATIONS_DIR).sort((a, b) => a.localeCompare(b))) {
    if (name.endsWith('.sql') && name < MIGRATION) base.exec(read(name));
  }
  before = base.export();
  base.close();
});

beforeEach(() => {
  db = new SQL.Database(before);
  db.exec('PRAGMA foreign_keys = ON;');
  seedSale(db, { sale_id: 'sale-1' });
  insertReturn('r1', 'sale-1', '1');
  db.run('INSERT INTO return_journal_lines (return_id, line_ref, quantity) VALUES (?, ?, 1)', [
    'r1',
    LINE_REF,
  ]);
});
afterEach(() => {
  db.close();
});

function insertReturn(returnId: string, saleId: string, n: string): void {
  db.run(
    `INSERT INTO return_journal (return_id, tenant_id, branch_id, terminal_id, sale_id,
       sale_number, server_sale_ref, external_id, operator_id, operator_session_id, currency_code,
       quoted_total_minor, request_body_json, state, created_at, updated_at)
     VALUES (?, 't', 'b', 'term-1', ?, 'n', ?, ?, 'op', 's', 'EGP', 100, '{}', 'pending', 'c', 'c')`,
    [returnId, saleId, SERVER_REF, `pos-pulse-return:${n.padStart(36, '0')}`],
  );
}

const rows = (sql: string): unknown[][] => db.exec(sql)[0]?.values ?? [];

/** Every index and trigger of the table, by name. */
const objects = (): unknown[][] =>
  rows(
    `SELECT name, sql FROM sqlite_master
      WHERE tbl_name = 'return_journal' AND type IN ('index', 'trigger') AND sql IS NOT NULL
      ORDER BY name`,
  );

const squash = (entries: unknown[][]): string[] =>
  entries.map(([name, sql]) =>
    [
      name,
      String(sql)
        .replace(/IF NOT EXISTS /g, '')
        .replace(/\s+/g, ' '),
    ].join(': '),
  );

describe(MIGRATION, () => {
  it('has a number of its own', () => {
    expect(readdirSync(MIGRATIONS_DIR).filter((f) => f.startsWith('0085_'))).toEqual([
      `${MIGRATION}.sql`,
    ]);
  });

  it('keeps every row, index and trigger, and adds the known-sale trigger', () => {
    const table = rows('SELECT * FROM return_journal');
    const lines = rows('SELECT * FROM return_journal_lines');
    const old = squash(objects());
    db.exec(SQL_TEXT);
    expect(rows('SELECT * FROM return_journal')).toEqual(table);
    expect(rows('SELECT * FROM return_journal_lines')).toEqual(lines);
    const now = squash(objects());
    expect(now.filter((o) => !o.startsWith('trg_return_journal_sale_known'))).toEqual(old);
    expect(now).toHaveLength(old.length + 1);
    expect(rows('PRAGMA foreign_key_check')).toEqual([]);
    expect(rows('PRAGMA foreign_keys')).toEqual([[1]]);
    expect(rows('PRAGMA legacy_alter_table')).toEqual([[0]]);
  });

  it('runs twice without harm (a crash before the bookkeeping row)', () => {
    db.exec(SQL_TEXT);
    db.exec(SQL_TEXT);
    expect(rows('SELECT return_id FROM return_journal')).toEqual([['r1']]);
    expect(objects().length).toBeGreaterThan(0);
  });

  it('takes a return of a sale this till never made, under the server ref', () => {
    expect(() => {
      insertReturn('r2', SERVER_REF, '2');
    }).toThrow(/FOREIGN KEY/);
    db.exec(SQL_TEXT);
    insertReturn('r2', SERVER_REF, '2');
    expect(rows(`SELECT COUNT(*) FROM device_event_seqs WHERE event_id = 'r2'`)).toEqual([[1]]);
  });

  it('still refuses a sale id that is neither a local sale nor the server sale', () => {
    db.exec(SQL_TEXT);
    expect(() => {
      insertReturn('r3', 'no-such-sale', '3');
    }).toThrow(/neither a local sale nor the server sale/);
  });

  it('still protects the journal: no delete, identity frozen, child rows still guarded', () => {
    db.exec(SQL_TEXT);
    expect(() => {
      db.run('DELETE FROM return_journal');
    }).toThrow(/DELETE is denied/);
    expect(() => {
      db.run(`UPDATE return_journal SET sale_id = 'x'`);
    }).toThrow(/immutable/);
    expect(() => {
      db.run('INSERT INTO return_journal_lines (return_id, line_ref, quantity) VALUES (?, ?, 1)', [
        'missing',
        LINE_REF,
      ]);
    }).toThrow(/header must be pending and unsent/);
  });
});
