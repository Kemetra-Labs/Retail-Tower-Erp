/**
 * RT-1836 — migration-shape and upgrade test for `0076_lost_demand_events`
 * ([GATED: migration], owner-delegated on RT-1836, 2026-12-15):
 *   • the number right after 0075, and only it;
 *   • one additive table and one index, nothing dropped or altered;
 *   • the CHECKs keep a row well-formed: id, scope, reason and kind enums, exactly one subject column (the
 *     one item_kind names), quantity 1..99, day, state;
 *   • no customer, price or money column;
 *   • it applies on a fresh database and on an existing (0075) one through the real runner, once, and a
 *     re-apply is a no-op.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import initSqlJs, { type Database as SqlJsDatabase, type SqlJsStatic } from 'sql.js';

import { runMigrations, readMigrationsFromDisk, type MigrationsDb } from '../../db/migrate.js';
import {
  freshSalesSyncDb,
  initSalesSyncSql,
} from '../../sales-sync/__tests__/__helpers__/sales-sync-fixture.js';
import { MIGRATIONS_DIR } from '../../operator/__tests__/__helpers__/offline-grant-fixture.js';

const MIGRATION = '0076_lost_demand_events';
const TABLE = 'lost_demand_events';
const SQL_TEXT = readFileSync(path.join(MIGRATIONS_DIR, `${MIGRATION}.sql`), 'utf8');
const ID_A = '0192f5a2-3b4c-7d8e-9f01-0000000000a1';
const ID_B = '0192f5a2-3b4c-7d8e-9f01-0000000000b2';
const PRODUCT = '0192f5a2-3b4c-7d8e-9f01-0000000000f1';
const AT = '2026-12-15T10:00:00.000Z';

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

function columns(target: SqlJsDatabase, table: string): string[] {
  return (target.exec(`PRAGMA table_info(${table})`)[0]?.values ?? []).map((r) => String(r[1]));
}

interface RowInput {
  client_event_id?: string;
  tenant_id?: string;
  branch_id?: string;
  terminal_id?: string;
  reason?: string;
  item_kind?: string;
  product_id?: string | null;
  barcode?: string | null;
  description?: string | null;
  quantity?: number;
  business_day?: string;
  state?: string;
}

function insert(o: RowInput = {}): void {
  db.run(
    `INSERT INTO ${TABLE}
       (client_event_id, tenant_id, branch_id, terminal_id, reason, item_kind, product_id, barcode,
        description, quantity, business_day, captured_at, state, next_attempt_at, enqueued_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      o.client_event_id ?? ID_A,
      o.tenant_id ?? 'tenant-1',
      o.branch_id ?? 'branch-1',
      o.terminal_id ?? 'terminal-1',
      o.reason ?? 'not_carried',
      o.item_kind ?? 'barcode',
      o.product_id === undefined ? null : o.product_id,
      o.barcode === undefined ? '6221000000099' : o.barcode,
      o.description === undefined ? null : o.description,
      o.quantity ?? 1,
      o.business_day ?? '2026-12-15',
      AT,
      o.state ?? 'pending',
      AT,
      AT,
    ],
  );
}

describe('0076 — lost demand events (RT-1836, [GATED: migration])', () => {
  it('is the only migration numbered 0076, right after 0075', () => {
    const names = readdirSync(MIGRATIONS_DIR).filter((n) => n.endsWith('.sql'));
    expect(names.filter((n) => n.startsWith('0076_'))).toEqual([`${MIGRATION}.sql`]);
    const sorted = [...names].sort((a, b) => a.localeCompare(b));
    expect(sorted[sorted.indexOf(`${MIGRATION}.sql`) - 1]).toBe(
      '0075_product_tracking_profile.sql',
    );
  });

  it('adds one table and one index, and drops or alters nothing', () => {
    const code = SQL_TEXT.replace(/--.*$/gm, '');
    expect(code.match(/^CREATE TABLE .*$/gm)).toEqual([`CREATE TABLE IF NOT EXISTS ${TABLE} (`]);
    expect(code.match(/^CREATE INDEX .*$/gm)).toEqual([
      'CREATE INDEX IF NOT EXISTS idx_lost_demand_events_due',
    ]);
    expect(code).not.toMatch(/DROP|ALTER|TRIGGER|UPDATE\s+\w+\s+SET|DELETE FROM|INSERT\s+INTO/i);
    expect(columns(db, TABLE)).toEqual([
      'client_event_id',
      'tenant_id',
      'branch_id',
      'terminal_id',
      'reason',
      'item_kind',
      'product_id',
      'barcode',
      'description',
      'quantity',
      'business_day',
      'captured_at',
      'state',
      'attempts',
      'next_attempt_at',
      'last_status',
      'enqueued_at',
      'settled_at',
      // Added by 0077 (RT-1845); freshSalesSyncDb applies the whole set.
      'cashier_user_id',
    ]);
  });

  it('holds no customer, price or money column', () => {
    for (const col of columns(db, TABLE)) {
      expect(col).not.toMatch(/customer|phone|name|loyalty|card|receipt|price|amount|minor|money/);
    }
  });

  it('carries the [GATED] approval note and the manual rollback', () => {
    expect(SQL_TEXT).toContain('[GATED: migration]');
    expect(SQL_TEXT).toContain('RT-1836');
    expect(SQL_TEXT).toContain('owner-delegated 2026-12-15');
    expect(SQL_TEXT).toMatch(/Rollback/);
  });

  it('defaults a new row to pending with no attempts', () => {
    insert();
    expect(
      db.exec(`SELECT state, attempts, last_status, settled_at FROM ${TABLE}`)[0]?.values,
    ).toEqual([['pending', 0, null, null]]);
  });

  it('accepts each kind with exactly its own subject column, and many rows per subject', () => {
    insert();
    insert({ client_event_id: ID_B }); // the same barcode again: no client cap
    insert({
      client_event_id: '0192f5a2-3b4c-7d8e-9f01-0000000000c3',
      item_kind: 'product',
      product_id: PRODUCT,
      barcode: null,
      reason: 'out_of_stock',
    });
    insert({
      client_event_id: '0192f5a2-3b4c-7d8e-9f01-0000000000d4',
      item_kind: 'text',
      description: 'blue umbrella',
      barcode: null,
      quantity: 99,
    });
    expect(db.exec(`SELECT COUNT(*) FROM ${TABLE}`)[0]?.values).toEqual([[4]]);
  });

  it.each([
    ['a short id', { client_event_id: 'abc' }],
    ['an empty tenant', { tenant_id: '' }],
    ['an empty branch', { branch_id: '' }],
    ['an empty terminal', { terminal_id: '' }],
    ['an unknown reason', { reason: 'expired' }],
    ['an unknown kind', { item_kind: 'service' }],
    ['a barcode row without a barcode', { barcode: null }],
    ['a barcode row with a description too', { description: 'xx' }],
    ['a barcode row with a product too', { product_id: PRODUCT }],
    ['a product row without a product', { item_kind: 'product', barcode: null }],
    ['a product row that names the barcode', { item_kind: 'product', product_id: PRODUCT }],
    ['a text row without a description', { item_kind: 'text', barcode: null }],
    ['an empty barcode', { barcode: '' }],
    ['a barcode over 200 characters', { barcode: '9'.repeat(201) }],
    ['a one-character description', { item_kind: 'text', barcode: null, description: 'a' }],
    [
      'a product id that is not 36 characters',
      { item_kind: 'product', barcode: null, product_id: 'p1' },
    ],
    ['quantity 0', { quantity: 0 }],
    ['quantity 100', { quantity: 100 }],
    ['a day that is not YYYY-MM-DD', { business_day: '15/12/2026' }],
    ['an unknown state', { state: 'lost' }],
  ])('refuses %s', (_name, input: RowInput) => {
    expect(() => {
      insert(input);
    }).toThrow(/CHECK/);
  });

  it('re-applies as a no-op: a queued row survives', () => {
    insert();
    db.exec(SQL_TEXT);
    expect(db.exec(`SELECT client_event_id FROM ${TABLE}`)[0]?.values).toEqual([[ID_A]]);
  });

  it('applies exactly once through the real runner on an existing database', () => {
    db.exec(`DROP INDEX idx_lost_demand_events_due; DROP TABLE ${TABLE};`);
    const applied: string[] = [];
    const runnerDb: MigrationsDb = {
      exec: (sql) => {
        db.exec(sql);
      },
      listAppliedNames: () => applied,
      recordApplied: (row) => applied.push(row.name),
      transaction: (fn) => fn(),
    };
    const files = [{ name: MIGRATION, sql: SQL_TEXT }];
    runMigrations({ db: runnerDb, files });
    runMigrations({ db: runnerDb, files });
    expect(applied).toEqual([MIGRATION]);
    expect(columns(db, TABLE)).toContain('business_day');
  });

  it('applies on a fresh, empty database with the whole migration set', () => {
    const fresh = new SQL.Database();
    try {
      const applied: string[] = [];
      const runnerDb: MigrationsDb = {
        exec: (sql) => {
          fresh.exec(sql);
        },
        listAppliedNames: () => applied,
        recordApplied: (row) => applied.push(row.name),
        transaction: (fn) => fn(),
      };
      runMigrations({ db: runnerDb, files: readMigrationsFromDisk(MIGRATIONS_DIR) });
      expect(applied).toContain(MIGRATION);
      expect(columns(fresh, TABLE)).toContain('client_event_id');
    } finally {
      fresh.close();
    }
  });
});
