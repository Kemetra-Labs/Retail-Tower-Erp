/**
 * RTV-20 B4 (`0079_trusted_clock_store`, [GATED: migration]): additive, ships empty, one sealed marks
 * row at most, and one queued incident per pairing, kind and episode.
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

const MIGRATION = '0079_trusted_clock_store';
const SQL_TEXT = readFileSync(path.join(MIGRATIONS_DIR, `${MIGRATION}.sql`), 'utf8');
const INCIDENT_COLUMNS =
  'tenant_id, branch_id, terminal_id, paired_at, kind, untrusted_episode, by_ms, trusted_floor_ms, from_wall_ms, anchored_at_ms';

let db: SqlJsDatabase;

beforeAll(initMigratedDbTemplate);
beforeEach(() => {
  db = cloneMigratedDb();
});
afterEach(() => {
  db.close();
});

const queue = (values: string): void => {
  db.run(`INSERT INTO clock_incident_queue (${INCIDENT_COLUMNS}) VALUES (${values})`);
};

describe(MIGRATION, () => {
  it('has a number of its own', () => {
    expect(readdirSync(MIGRATIONS_DIR).filter((f) => f.startsWith('0079_'))).toEqual([
      `${MIGRATION}.sql`,
    ]);
  });

  it('creates exactly two empty tables and touches nothing else', () => {
    const statements = SQL_TEXT.split(/\r?\n/u)
      .filter((line) => !line.startsWith('--'))
      .join(' ');
    expect(statements.match(/CREATE TABLE/g)).toHaveLength(2);
    expect(statements).not.toMatch(/ALTER |DROP |INSERT |UPDATE |DELETE |TRIGGER/);
    for (const table of ['trusted_clock_marks', 'clock_incident_queue']) {
      expect(db.exec(`SELECT COUNT(*) FROM ${table}`)[0]?.values).toEqual([[0]]);
    }
  });

  it.each([
    ['a second row', "2, x'01', 't'"],
    ['a text body', "1, 'plain', 't'"],
    ['an empty body', "1, x'', 't'"],
  ])('refuses %s of marks', (_label, values) => {
    expect(() => db.run(`INSERT INTO trusted_clock_marks VALUES (${values})`)).toThrow(/CHECK/);
  });

  it('keeps one incident per pairing, kind and episode', () => {
    queue("'t', 'b', 'term', 1, 'ran_ahead', 7, 5, 1, 2, 3");
    queue("'t', 'b', 'term', 1, 'rolled_back', 7, 5, 1, 2, 3");
    queue("'t', 'b', 'term', 2, 'ran_ahead', 7, 5, 1, 2, 3");
    expect(() => {
      queue("'t', 'b', 'term', 1, 'ran_ahead', 7, 9, 1, 2, 3");
    }).toThrow(/UNIQUE/);
    expect(() => {
      queue("'t', 'b', 'term', 1, 'other', 8, 5, 1, 2, 3");
    }).toThrow(/CHECK/);
  });
});
