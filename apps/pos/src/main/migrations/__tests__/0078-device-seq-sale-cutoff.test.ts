/**
 * RTV-24 (`0078_device_seq_sale_cutoff`, [GATED: migration]): one append-only row holding the highest
 * event number issued before the upgrade. What the till does with it is covered in
 * `device-health/__tests__/device-seq-sale-wire.test.ts`.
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
  handleFor,
  seedOutbox,
  seedSale,
} from '../../sales-sync/__tests__/__helpers__/sales-sync-fixture.js';

const MIGRATION = '0078_device_seq_sale_cutoff';
const SQL_TEXT = readFileSync(path.join(MIGRATIONS_DIR, `${MIGRATION}.sql`), 'utf8');

let SQL: SqlJsStatic;
let db: SqlJsDatabase;

beforeAll(async () => {
  SQL = await initSqlJs();
});
beforeEach(() => {
  db = new SQL.Database();
  db.exec('PRAGMA foreign_keys = ON;');
});
afterEach(() => {
  db.close();
});

function migrate(keep: (name: string) => boolean): void {
  runMigrations({
    db: bindMigrationsDb(handleFor(db)),
    files: readMigrationsFromDisk(MIGRATIONS_DIR).filter((f) => keep(f.name)),
  });
}
const upgrade = (): void => {
  migrate((name) => name <= MIGRATION);
};
function enqueueSale(saleId: string): void {
  seedSale(db, { sale_id: saleId });
  seedOutbox(db, { sale_id: saleId });
}
const rows = (): unknown =>
  db.exec('SELECT id, last_unsent_seq FROM device_seq_sale_cutoff')[0]?.values;

describe('0078_device_seq_sale_cutoff', () => {
  it('has a unique number and changes no existing table', () => {
    expect(readdirSync(MIGRATIONS_DIR).filter((f) => f.startsWith('0078_'))).toEqual([
      `${MIGRATION}.sql`,
    ]);
    const code = SQL_TEXT.replace(/--.*$/gm, '');
    expect(code).not.toMatch(/ALTER TABLE|DROP|DELETE FROM|UPDATE\s+\w+\s+SET/i);
    expect(code.match(/CREATE TABLE/g)).toHaveLength(1);
    expect(code.match(/INSERT INTO (\w+)/g)).toEqual(['INSERT INTO device_seq_sale_cutoff']);
  });

  it('records 0 on a new till, and on one upgraded from before 0074', () => {
    migrate((name) => name < '0074');
    enqueueSale('legacy');
    upgrade();
    expect(rows()).toEqual([[1, 0]]);
  });

  it('records the highest number issued before the upgrade, once', () => {
    migrate((name) => name < MIGRATION);
    enqueueSale('sale-1');
    enqueueSale('sale-2');
    upgrade();
    enqueueSale('sale-3');
    upgrade(); // a later start
    expect(rows()).toEqual([[1, 2]]);
  });

  it('is append-only and holds one row', () => {
    upgrade();
    expect(() => db.run('UPDATE device_seq_sale_cutoff SET last_unsent_seq = 9')).toThrow(
      /append-only/,
    );
    expect(() => db.run('DELETE FROM device_seq_sale_cutoff')).toThrow(/append-only/);
    expect(() => db.run('INSERT INTO device_seq_sale_cutoff VALUES (2, 0)')).toThrow(/CHECK/);
  });

  it('an older build refuses the database, so it cannot send unnumbered sales above the cutoff', () => {
    upgrade();
    expect(() => {
      migrate((name) => name < MIGRATION);
    }).toThrow(SchemaAheadError);
  });
});
