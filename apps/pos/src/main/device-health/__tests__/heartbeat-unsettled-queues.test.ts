import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Database as SqlJsDatabase } from 'sql.js';

import {
  freshSalesSyncDb,
  handleFor,
  initSalesSyncSql,
  seedSale,
} from '../../sales-sync/__tests__/__helpers__/sales-sync-fixture.js';
import { journalVoid } from '../../sale-void/__tests__/__helpers__/sale-void-payout-fixture.js';
import { createUnsettledQueueReader, type UnsettledJournal } from '../heartbeat-facts.js';

/**
 * RT-1635 (RT-1491 slice B) — the till's unsettled voids and returns, read from the real local
 * journals (migrations 0054 and the return journal). `pending` or `unknown` rows are unsettled:
 * both are re-sent and move stock once Backend-Core records them. `refused` and `confirmed` are
 * settled. Split by pairing like the sale queue; an unreadable journal is unknown (null).
 */

let db: SqlJsDatabase;

beforeAll(async () => {
  await initSalesSyncSql();
});

beforeEach(() => {
  db = freshSalesSyncDb();
});

afterEach(() => {
  db.close();
});

const T0 = '2026-12-02T10:00:00.000Z';

function reader(journal: UnsettledJournal, terminalId: string | null = 'term-1') {
  return createUnsettledQueueReader({
    db: handleFor(db),
    journal,
    tenantId: 'tenant-1',
    branchId: 'branch-1',
    currentTerminalId: () => terminalId,
  });
}

function journalReturn(
  n: number,
  state: string,
  terminalId = 'term-1',
  branchId = 'branch-1',
): void {
  const saleId = `rsale-${String(n)}`;
  seedSale(db, { sale_id: saleId });
  db.run(
    `INSERT INTO return_journal (return_id, tenant_id, branch_id, terminal_id, sale_id,
       sale_number, server_sale_ref, external_id, operator_id, operator_session_id,
       currency_code, quoted_total_minor, request_body_json, state, created_at, updated_at)
     VALUES (?, 'tenant-1', ?, ?, ?, ?, ?, ?, 'op', 'sess', 'EGP', 1500, '{}', 'pending', ?, ?)`,
    [
      `r${String(n)}`,
      branchId,
      terminalId,
      saleId,
      `SN-${saleId}`,
      '0190f5a2-7b3c-7d4e-8f90-a1b2c3d4e5f6',
      `pos-pulse-return:0190f5a2-7b3c-7d4e-8f90-${String(n).padStart(12, '0')}`,
      T0,
      T0,
    ],
  );
  if (state === 'unknown') {
    db.run(`UPDATE return_journal SET state = 'unknown' WHERE return_id = ?`, [`r${String(n)}`]);
  } else if (state === 'refused') {
    db.run(
      `UPDATE return_journal SET state = 'refused', refusal_reason = 'return_tender_mismatch' WHERE return_id = ?`,
      [`r${String(n)}`],
    );
  }
}

describe('createUnsettledQueueReader: voids', () => {
  it('is zero on an empty journal (reported, not unknown)', () => {
    expect(reader('sale_void_journal')()).toEqual({ pending: 0, heldPreviousPairing: 0 });
  });

  it('counts pending and unknown voids of this pairing, and never a confirmed or refused one', () => {
    journalVoid(db, 'pending', 1);
    journalVoid(db, 'unknown', 2);
    journalVoid(db, 'confirmed', 3);
    journalVoid(db, 'refused', 4);
    expect(reader('sale_void_journal')()).toEqual({ pending: 2, heldPreviousPairing: 0 });
  });

  it('counts an earlier pairing as held, and everything as held when unpaired', () => {
    journalVoid(db, 'pending', 1);
    journalVoid(db, 'unknown', 2);
    expect(reader('sale_void_journal', 'term-2')()).toEqual({ pending: 0, heldPreviousPairing: 2 });
    expect(reader('sale_void_journal', null)()).toEqual({ pending: 0, heldPreviousPairing: 2 });
  });

  it('is unknown (null), never a throw, when the journal cannot be read', () => {
    db.run('DROP TABLE IF EXISTS sale_void_payout_claims');
    db.run('DROP TABLE IF EXISTS sale_void_payouts');
    db.run('ALTER TABLE sale_void_journal RENAME TO sale_void_journal_gone');
    expect(reader('sale_void_journal')()).toBeNull();
    const throwing = createUnsettledQueueReader({
      db: {
        prepare: () => {
          throw new Error('database closed');
        },
      },
      journal: 'sale_void_journal',
      tenantId: 'tenant-1',
      branchId: 'branch-1',
      currentTerminalId: () => 'term-1',
    });
    expect(throwing()).toBeNull();
  });
});

describe('createUnsettledQueueReader: returns', () => {
  it('counts pending and unknown returns of this pairing and branch, not a refused one or another branch', () => {
    journalReturn(1, 'pending');
    journalReturn(2, 'unknown');
    journalReturn(3, 'refused');
    journalReturn(4, 'pending', 'term-old');
    journalReturn(5, 'pending', 'term-1', 'branch-2');
    expect(reader('return_journal')()).toEqual({ pending: 2, heldPreviousPairing: 1 });
  });

  it('is unknown (null) when the current terminal read throws', () => {
    const read = createUnsettledQueueReader({
      db: handleFor(db),
      journal: 'return_journal',
      tenantId: 'tenant-1',
      branchId: 'branch-1',
      currentTerminalId: () => {
        throw new Error('pairing store unreadable');
      },
    });
    expect(read()).toBeNull();
  });
});
