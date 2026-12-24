/** RTV-20 B4 (`0082_cart_line_pricing`, [GATED: migration]): additive, and a record cannot contradict itself. */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  MIGRATIONS_DIR,
  cloneMigratedDb,
  initMigratedDbTemplate,
} from '../../db/__tests__/__helpers__/migrated-db.js';

const MIGRATION = '0082_cart_line_pricing';
const SQL_TEXT = readFileSync(path.join(MIGRATIONS_DIR, `${MIGRATION}.sql`), 'utf8');

let db: SqlJsDatabase;

beforeAll(initMigratedDbTemplate);
beforeEach(() => {
  db = cloneMigratedDb();
});
afterEach(() => {
  db.close();
});

/** source_scope, priced_at_ms, priced_at_upper_ms, clock_state, untrusted_episode */
const insert = (values: (string | number | null)[]): void => {
  db.run(
    `INSERT INTO cart_line_pricing (line_id, price_event_id, price_kind, pricing_revision,
       time_basis_epoch, stale, source_scope, priced_at_ms, priced_at_upper_ms, clock_state,
       untrusted_episode) VALUES ('l', 'e', 'regular', 1, 0, 0, ?, ?, ?, ?, ?)`,
    values,
  );
};

describe(MIGRATION, () => {
  it('has a number of its own', () => {
    expect(readdirSync(MIGRATIONS_DIR).filter((f) => f.startsWith('0082_'))).toEqual([
      `${MIGRATION}.sql`,
    ]);
  });

  it('only adds: one empty table and one index', () => {
    const statements = SQL_TEXT.split(/\r?\n/u)
      .filter((line) => !line.startsWith('--'))
      .join(' ');
    expect(statements.match(/CREATE TABLE/g)).toHaveLength(1);
    expect(statements.match(/CREATE INDEX/g)).toHaveLength(1);
    expect(statements).not.toMatch(/ALTER |DROP |INSERT |UPDATE |DELETE |TRIGGER/);
    expect(db.exec('SELECT * FROM cart_line_pricing')).toEqual([]);
  });

  it('takes a record for each clock state', () => {
    insert(['book', 1, 1, 'anchored', null]);
    db.run('DELETE FROM cart_line_pricing');
    insert(['store', 1, 5, 'suspect', 7]);
  });

  it.each([
    ['an unknown scope', ['shelf', 1, 1, 'anchored', null]],
    ['a latest instant before the earliest', ['book', 2, 1, 'anchored', null]],
    ['an episode while anchored', ['book', 1, 1, 'anchored', 7]],
    ['no episode while unverified', ['book', 1, 1, 'unverified', null]],
  ])('refuses %s', (_name, values) => {
    expect(() => {
      insert(values);
    }).toThrow(/CHECK/);
  });
});
