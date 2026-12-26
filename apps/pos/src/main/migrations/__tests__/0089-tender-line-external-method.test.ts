/**
 * RTV-170 (`0089_tender_line_external_method`, [GATED: migration]) — one nullable column: every
 * existing line keeps its meaning (a card), and only a wallet or InstaPay payment can use it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import initSqlJs, { type Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { MIGRATIONS_DIR } from '../../db/__tests__/__helpers__/migrated-db.js';

const MIGRATION = '0089_tender_line_external_method';
const read = (name: string): string => readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8');

let before: Uint8Array;
let db: SqlJsDatabase;
let SQL: Awaited<ReturnType<typeof initSqlJs>>;

const rows = (sql: string): unknown[][] => db.exec(sql)[0]?.values ?? [];
/** The table's indexes and triggers. */
const objects = (): unknown[][] =>
  rows(
    `SELECT name, sql FROM sqlite_master
      WHERE tbl_name = 'payment_tender_lines' AND type IN ('index', 'trigger') ORDER BY name`,
  );

beforeAll(async () => {
  SQL = await initSqlJs();
  const base = new SQL.Database();
  for (const name of readdirSync(MIGRATIONS_DIR).sort((a, b) => a.localeCompare(b))) {
    if (name.endsWith('.sql') && name < MIGRATION) base.exec(read(name));
  }
  before = base.export();
  base.close();
});

beforeEach(() => {
  db = new SQL.Database(before);
  db.run(
    `INSERT INTO payment_attempts (payment_attempt_id, tenant_id, branch_id, terminal_id,
       acting_operator_id, operator_session_id, envelope_handoff_action_id, envelope_cart_id,
       envelope_subtotal_minor, state, started_at, last_action_id)
     VALUES ('pa', 't', 'b', 'term', 'op', 's', 'h', 'c', 100, 'started', 'now', 'a')`,
  );
  insert('old-card', 'external_card_terminal', 1);
});
afterEach(() => {
  db.close();
});

function insert(id: string, type: string, order: number, method?: string): void {
  const [column, mark] = method === undefined ? ['', ''] : [', external_method', ', ?'];
  db.run(
    `INSERT INTO payment_tender_lines (tender_line_id, payment_attempt_id, tender_type,
       amount_applied_minor, state, attribution_operator_id, apply_order, last_action_id${column})
     VALUES (?, 'pa', ?, 100, 'applied', 'op', ?, ?${mark})`,
    [id, type, order, `act-${id}`, ...(method === undefined ? [] : [method])],
  );
}

describe('0089 payment_tender_lines.external_method', () => {
  it('keeps every row, index and trigger; an existing line has no method (a card)', () => {
    const then = { rows: rows('SELECT * FROM payment_tender_lines'), objects: objects() };
    db.exec(read(`${MIGRATION}.sql`));
    expect(rows('SELECT * FROM payment_tender_lines')).toEqual(
      then.rows.map((row) => [...row, null]),
    );
    expect(objects()).toEqual(then.objects);
  });

  it('takes the two methods on an outside payment, and nothing else', () => {
    db.exec(read(`${MIGRATION}.sql`));
    insert('wallet', 'external_card_terminal', 2, 'mobile_wallet');
    insert('instapay', 'external_card_terminal', 3, 'instapay');
    const refused: [string, string][] = [
      ['external_card_terminal', 'card'],
      ['external_card_terminal', ''],
      ['cash', 'mobile_wallet'],
      ['internal_voucher', 'instapay'],
    ];
    for (const [type, method] of refused) {
      expect(() => {
        insert('bad', type, 4, method);
      }, `${type} ${method}`).toThrow(/CHECK constraint failed/);
    }
    expect(rows('SELECT COUNT(*) FROM payment_tender_lines')).toEqual([[3]]);
  });
});
