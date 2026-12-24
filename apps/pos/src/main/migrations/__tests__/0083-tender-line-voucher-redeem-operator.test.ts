/**
 * RTV-102 (`0083_tender_line_voucher_redeem_operator`): one nullable column, for voucher lines only.
 * Existing lines read as never asked for.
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

const MIGRATION = '0083_tender_line_voucher_redeem_operator';
const SQL_TEXT = readFileSync(path.join(MIGRATIONS_DIR, `${MIGRATION}.sql`), 'utf8');

let db: SqlJsDatabase;

beforeAll(initMigratedDbTemplate);
beforeEach(() => {
  db = cloneMigratedDb();
  db.run(
    `INSERT INTO payment_attempts (payment_attempt_id, tenant_id, branch_id, terminal_id,
       acting_operator_id, operator_session_id, envelope_handoff_action_id, envelope_cart_id,
       envelope_subtotal_minor, state, started_at, last_action_id)
     VALUES ('pa', 't', 'b', 'till', 'op', 's', 'h', 'c', 100, 'started', '2026-12-24T10:00:00.000Z', 'a')`,
  );
});
afterEach(() => {
  db.close();
});

function insertLine(id: string, tender_type: string, apply_order: number): void {
  db.run(
    `INSERT INTO payment_tender_lines (tender_line_id, payment_attempt_id, tender_type,
       amount_applied_minor, state, applied_at, voucher_redemption_intent_token,
       attribution_operator_id, apply_order, last_action_id)
     VALUES (?, 'pa', ?, 50, 'applied', '2026-12-24T10:00:01.000Z', ?, 'op', ?, ?)`,
    [id, tender_type, tender_type === 'internal_voucher' ? 'intent' : null, apply_order, `a-${id}`],
  );
}

const mark = (id: string) =>
  db.run(
    `UPDATE payment_tender_lines SET voucher_redeem_operator_user_id = 'user-1' WHERE tender_line_id = ?`,
    [id],
  );

describe(MIGRATION, () => {
  it('has a number of its own', () => {
    expect(readdirSync(MIGRATIONS_DIR).filter((f) => f.startsWith('0083_'))).toEqual([
      `${MIGRATION}.sql`,
    ]);
  });

  it('keeps the lines, and marks none as asked for', () => {
    db.exec('ALTER TABLE payment_tender_lines DROP COLUMN voucher_redeem_operator_user_id');
    insertLine('v', 'internal_voucher', 1);
    db.exec(SQL_TEXT);
    expect(
      db.exec(
        'SELECT tender_line_id, state, voucher_redeem_operator_user_id FROM payment_tender_lines',
      )[0]?.values,
    ).toEqual([['v', 'applied', null]]);
  });

  it('takes a value on a voucher line only', () => {
    insertLine('v', 'internal_voucher', 1);
    insertLine('c', 'cash', 2);
    mark('v');
    expect(() => mark('c')).toThrow(/CHECK/);
  });
});
