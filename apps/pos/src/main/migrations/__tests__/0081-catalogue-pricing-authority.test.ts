/**
 * RTV-20 B4 (`0081_catalogue_pricing_authority`, [GATED: migration]): additive, and the two product
 * tables without a price keep the columns of `products`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  MIGRATIONS_DIR,
  cloneMigratedDb,
  initMigratedDbTemplate,
} from '../../db/__tests__/__helpers__/migrated-db.js';

const MIGRATION = '0081_catalogue_pricing_authority';
const SQL_TEXT = readFileSync(path.join(MIGRATIONS_DIR, `${MIGRATION}.sql`), 'utf8');

let db: SqlJsDatabase;

beforeAll(initMigratedDbTemplate);
beforeEach(() => {
  db = cloneMigratedDb();
});
afterEach(() => {
  db.close();
});

const columns = (table: string): unknown[] =>
  (db.exec(`SELECT name FROM pragma_table_info('${table}') ORDER BY name`)[0]?.values ?? []).flat();

describe(MIGRATION, () => {
  it('has a number of its own', () => {
    expect(readdirSync(MIGRATIONS_DIR).filter((f) => f.startsWith('0081_'))).toEqual([
      `${MIGRATION}.sql`,
    ]);
  });

  it('only adds: two empty tables and one empty column', () => {
    const statements = SQL_TEXT.split(/\r?\n/u)
      .filter((line) => !line.startsWith('--'))
      .join(' ');
    expect(statements.match(/CREATE TABLE/g)).toHaveLength(2);
    expect(statements.match(/ALTER TABLE \w+\s+ADD COLUMN/g)).toHaveLength(1);
    expect(statements).not.toMatch(/DROP |INSERT |UPDATE |DELETE |TRIGGER/);
  });

  it('keeps both tables to the columns of products, without a price', () => {
    const expected = columns('products').filter((name) => name !== 'price_minor');
    expect(columns('products_unpriced')).toEqual(expected);
    expect(columns('products_unpriced_staging')).toEqual(expected);
  });

  it('knows only the two authorities, and none for an older catalogue', () => {
    db.run(`INSERT INTO catalogue_sync_state (tenant_id, branch_id) VALUES ('t', 'b')`);
    expect(db.exec('SELECT pricing_authority FROM catalogue_sync_state')[0]?.values).toEqual([
      [null],
    ]);
    expect(() => db.run(`UPDATE catalogue_sync_state SET pricing_authority = 'other'`)).toThrow(
      /CHECK/,
    );
  });
});
