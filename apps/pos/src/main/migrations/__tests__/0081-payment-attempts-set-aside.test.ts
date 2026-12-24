/**
 * RTV-116 (`0081_payment_attempts_set_aside`): one nullable column, and the one-open-payment index
 * narrowed to attempts that are not set aside. Nothing is set aside by the upgrade.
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

const MIGRATION = '0081_payment_attempts_set_aside';
const SQL_TEXT = readFileSync(path.join(MIGRATIONS_DIR, `${MIGRATION}.sql`), 'utf8');
const PREDECESSOR_INDEX = `
  DROP INDEX payment_attempts_one_started_per_terminal;
  ALTER TABLE payment_attempts DROP COLUMN set_aside_at;
  CREATE UNIQUE INDEX payment_attempts_one_started_per_terminal
    ON payment_attempts (terminal_id) WHERE state = 'started';`;

let db: SqlJsDatabase;

beforeAll(initMigratedDbTemplate);
beforeEach(() => {
  db = cloneMigratedDb();
});
afterEach(() => {
  db.close();
});

function insertStarted(id: string, terminal: string): void {
  db.run(
    `INSERT INTO payment_attempts (payment_attempt_id, tenant_id, branch_id, terminal_id,
       acting_operator_id, operator_session_id, envelope_handoff_action_id, envelope_cart_id,
       envelope_subtotal_minor, state, started_at, last_action_id)
     VALUES (?, 't', 'b', ?, 'op', 's', ?, ?, 100, 'started', '2026-12-24T10:00:00.000Z', ?)`,
    [id, terminal, `h-${id}`, `c-${id}`, `a-${id}`],
  );
}

describe(MIGRATION, () => {
  it('has a number of its own', () => {
    expect(readdirSync(MIGRATIONS_DIR).filter((f) => f.startsWith('0081_'))).toEqual([
      `${MIGRATION}.sql`,
    ]);
  });

  it('keeps an open payment open, and sets nothing aside', () => {
    db.exec(PREDECESSOR_INDEX);
    insertStarted('p1', 'till-1');
    db.exec(SQL_TEXT);
    expect(
      db.exec(`SELECT payment_attempt_id, state, set_aside_at FROM payment_attempts`)[0]?.values,
    ).toEqual([['p1', 'started', null]]);
  });

  it('still refuses a second open payment on a terminal, unless the first is set aside', () => {
    insertStarted('p1', 'till-1');
    expect(() => {
      insertStarted('p2', 'till-1');
    }).toThrow(/UNIQUE/);
    db.run(`UPDATE payment_attempts SET set_aside_at = '2026-12-24T10:01:00.000Z'`);
    insertStarted('p2', 'till-1');
    // Opening the first again while the second is open is refused by the same index.
    expect(() =>
      db.run(`UPDATE payment_attempts SET set_aside_at = NULL WHERE payment_attempt_id = 'p1'`),
    ).toThrow(/UNIQUE/);
  });
});
