/**
 * RTV-20 B4 (`0080_pricing_projection`, [GATED: migration]): additive, ships empty, and refuses the states
 * that would let the till sell from, or vouch for, a price list it did not apply.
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

const MIGRATION = '0080_pricing_projection';
const SQL_TEXT = readFileSync(path.join(MIGRATIONS_DIR, `${MIGRATION}.sql`), 'utf8');

let db: SqlJsDatabase;

beforeAll(initMigratedDbTemplate);
beforeEach(() => {
  db = cloneMigratedDb();
});
afterEach(() => {
  db.close();
});

describe(MIGRATION, () => {
  it('has a number of its own', () => {
    expect(readdirSync(MIGRATIONS_DIR).filter((f) => f.startsWith('0080_'))).toEqual([
      `${MIGRATION}.sql`,
    ]);
  });

  it('creates exactly three empty tables and touches nothing else', () => {
    const statements = SQL_TEXT.split(/\r?\n/u)
      .filter((line) => !line.startsWith('--'))
      .join(' ');
    expect(statements.match(/CREATE TABLE/g)).toHaveLength(3);
    expect(statements).not.toMatch(/ALTER |DROP |INSERT |UPDATE |DELETE |TRIGGER/);
    for (const table of ['pricing_segments', 'pricing_sync_state', 'pricing_ack_queue']) {
      expect(db.exec(`SELECT COUNT(*) FROM ${table}`)[0]?.values).toEqual([[0]]);
    }
  });

  it.each([
    ['a live list with no applied pair', 'active_generation', '1'],
    ['an applied pair with no live list', 'applied_revision', '1'],
    ['a tag with no applied pair', 'etag', `'"x"'`],
    ['an unknown failure', 'failure_code', "'other'"],
  ])('refuses %s', (_label, column, value) => {
    expect(() =>
      db.run(
        `INSERT INTO pricing_sync_state (id, tenant_id, branch_id, terminal_id, paired_at, ${column})
         VALUES (1, 't', 'b', 'term', 1, ${value})`,
      ),
    ).toThrow(/CHECK/);
  });

  it.each([
    ['a failure with no code', "'failed', NULL, NULL"],
    ['a failure with an unknown code', "'failed', 'other', NULL"],
    ['an applied report with no time', "'applied', NULL, NULL"],
    ['a received report with a code', "'received', 'storage', NULL"],
  ])('refuses %s', (_label, values) => {
    expect(() =>
      db.run(
        `INSERT INTO pricing_ack_queue (tenant_id, branch_id, terminal_id, paired_at, store_revision,
           time_basis_epoch, clock_state, status, failure_code, applied_at_ms)
         VALUES ('t', 'b', 'term', 1, 1, 0, 'anchored', ${values})`,
      ),
    ).toThrow(/CHECK/);
  });
});
