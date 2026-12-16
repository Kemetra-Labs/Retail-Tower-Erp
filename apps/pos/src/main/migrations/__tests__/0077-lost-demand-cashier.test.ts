/**
 * RT-1845 — migration-shape and upgrade test for `0077_lost_demand_cashier`
 * ([GATED: migration], owner-delegated on RT-1845, 2026-12-16):
 *   • the number right after 0076, and only it;
 *   • exactly one additive, nullable column on `lost_demand_events`, nothing dropped or rewritten;
 *   • the CHECK keeps the column NULL or a 36-character id;
 *   • a row queued before the upgrade survives with a NULL cashier (the envelope path);
 *   • it applies once through the real runner, after 0076.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import initSqlJs, { type Database as SqlJsDatabase, type SqlJsStatic } from 'sql.js';

import { runMigrations, readMigrationsFromDisk, type MigrationsDb } from '../../db/migrate.js';
import { MIGRATIONS_DIR } from '../../operator/__tests__/__helpers__/offline-grant-fixture.js';

const MIGRATION = '0077_lost_demand_cashier';
const PREVIOUS = '0076_lost_demand_events';
const TABLE = 'lost_demand_events';
const SQL_TEXT = readFileSync(path.join(MIGRATIONS_DIR, `${MIGRATION}.sql`), 'utf8');
const PREVIOUS_SQL = readFileSync(path.join(MIGRATIONS_DIR, `${PREVIOUS}.sql`), 'utf8');
const ID_A = '0192f5a2-3b4c-7d8e-9f01-0000000000a1';
const ID_B = '0192f5a2-3b4c-7d8e-9f01-0000000000b2';
const CASHIER = '0192f5a2-3b4c-7d8e-9f01-0000000000c1';
const AT = '2026-12-16T10:00:00.000Z';

let SQL: SqlJsStatic;
let db: SqlJsDatabase;

beforeAll(async () => {
  SQL = await initSqlJs();
});

beforeEach(() => {
  db = new SQL.Database();
  db.exec(PREVIOUS_SQL);
});

afterEach(() => {
  db.close();
});

function columns(): string[] {
  return (db.exec(`PRAGMA table_info(${TABLE})`)[0]?.values ?? []).map((r) => String(r[1]));
}

function insert(id: string, cashier?: string | null): void {
  const withCashier = cashier !== undefined;
  db.run(
    `INSERT INTO ${TABLE}
       (client_event_id, tenant_id, branch_id, terminal_id, reason, item_kind, barcode, quantity,
        business_day, captured_at, next_attempt_at, enqueued_at${withCashier ? ', cashier_user_id' : ''})
     VALUES (?, 'tenant-1', 'branch-1', 'terminal-1', 'not_carried', 'barcode', '6221000000099', 1,
        '2026-12-16', ?, ?, ?${withCashier ? ', ?' : ''})`,
    withCashier ? [id, AT, AT, AT, cashier] : [id, AT, AT, AT],
  );
}

function runner(target: SqlJsDatabase, applied: string[]): MigrationsDb {
  return {
    exec: (sql) => {
      target.exec(sql);
    },
    listAppliedNames: () => applied,
    recordApplied: (row) => applied.push(row.name),
    transaction: (fn) => fn(),
  };
}

describe('0077 — lost demand cashier (RT-1845, [GATED: migration])', () => {
  it('is the only migration numbered 0077, right after 0076', () => {
    const names = readdirSync(MIGRATIONS_DIR).filter((n) => n.endsWith('.sql'));
    expect(names.filter((n) => n.startsWith('0077_'))).toEqual([`${MIGRATION}.sql`]);
    const sorted = [...names].sort((a, b) => a.localeCompare(b));
    expect(sorted[sorted.indexOf(`${MIGRATION}.sql`) - 1]).toBe(`${PREVIOUS}.sql`);
  });

  it('adds exactly one nullable column and drops or rewrites nothing', () => {
    const code = SQL_TEXT.replace(/--.*$/gm, '');
    expect(code).not.toMatch(/DROP|CREATE|TRIGGER|UPDATE\s+\w+\s+SET|DELETE FROM|INSERT\s+INTO/i);
    expect(code.match(/ALTER TABLE/g)).toHaveLength(1);
    const before = columns();
    db.exec(SQL_TEXT);
    expect(columns()).toEqual([...before, 'cashier_user_id']);
    const info = db.exec(`PRAGMA table_info(${TABLE})`)[0]?.values ?? [];
    const col = info.find((r) => r[1] === 'cashier_user_id');
    expect(col?.[3]).toBe(0); // notnull = 0
    expect(col?.[4]).toBeNull(); // no default
  });

  it('carries the [GATED] approval note and the manual rollback', () => {
    expect(SQL_TEXT).toContain('[GATED: migration]');
    expect(SQL_TEXT).toContain('RT-1845');
    expect(SQL_TEXT).toContain('owner-delegated 2026-12-16');
    expect(SQL_TEXT).toMatch(/Rollback/);
  });

  it('keeps a row queued before the upgrade, with a NULL cashier', () => {
    insert(ID_A);
    db.exec(SQL_TEXT);
    expect(db.exec(`SELECT client_event_id, cashier_user_id FROM ${TABLE}`)[0]?.values).toEqual([
      [ID_A, null],
    ]);
  });

  it('accepts NULL or a 36-character id and refuses anything else', () => {
    db.exec(SQL_TEXT);
    insert(ID_A, CASHIER);
    insert(ID_B, null);
    expect(db.exec(`SELECT COUNT(*) FROM ${TABLE}`)[0]?.values).toEqual([[2]]);
    expect(() => {
      insert('0192f5a2-3b4c-7d8e-9f01-0000000000d4', 'cashier-7');
    }).toThrow(/CHECK/);
    expect(() => {
      insert('0192f5a2-3b4c-7d8e-9f01-0000000000e5', '');
    }).toThrow(/CHECK/);
  });

  it('applies exactly once through the real runner on an existing (0076) database', () => {
    const applied: string[] = [];
    const files = [{ name: MIGRATION, sql: SQL_TEXT }];
    runMigrations({ db: runner(db, applied), files });
    runMigrations({ db: runner(db, applied), files });
    expect(applied).toEqual([MIGRATION]);
    expect(columns()).toContain('cashier_user_id');
  });

  it('applies on a fresh, empty database with the whole migration set', () => {
    const fresh = new SQL.Database();
    try {
      const applied: string[] = [];
      runMigrations({ db: runner(fresh, applied), files: readMigrationsFromDisk(MIGRATIONS_DIR) });
      expect(applied.indexOf(MIGRATION)).toBe(applied.indexOf(PREVIOUS) + 1);
      const cols = (fresh.exec(`PRAGMA table_info(${TABLE})`)[0]?.values ?? []).map((r) => r[1]);
      expect(cols).toContain('cashier_user_id');
    } finally {
      fresh.close();
    }
  });
});
