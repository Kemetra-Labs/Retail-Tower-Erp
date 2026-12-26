/**
 * RTV-154 — the sale's drawer on a till that has one, over the real migrations and the real
 * drawer-events repository: cash opens it once (also when the receipt failed), card does not,
 * and a second dispatch (retry, reprint, a race) never opens it again.
 */
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDrawerKickDispatcher } from '../../../../src/main/drawer/drawer-kick.js';
import type { DrawerKickResult } from '../../../../src/main/drawer/drawer-kick-transport.js';
import type { SaleAuditEmitter } from '../../../../src/main/sales/audit-emitter.js';
import { bindDrawerEventsRepository } from '../../../../src/main/sales/repositories/drawer-events.repository.js';
import {
  freshSalesSyncDb,
  initSalesSyncSql,
  seedSale,
} from '../../../../src/main/sales-sync/__tests__/__helpers__/sales-sync-fixture.js';
import { makeSqlJsHandle } from '../cart/__helpers__/sql-js-handle.js';

const CASH = JSON.stringify([{ tender_type: 'cash', amount_applied_minor: 100 }]);
const CARD = JSON.stringify([{ tender_type: 'external_card_terminal', amount_applied_minor: 100 }]);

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

function harness(
  hasDrawer = true,
  drawerEventsRepo = bindDrawerEventsRepository(makeSqlJsHandle(db)),
) {
  const kick = vi.fn((): Promise<DrawerKickResult> => Promise.resolve({ ok: true }));
  const dispatcher = createDrawerKickDispatcher({
    drawerEventsRepo,
    transport: { kick },
    hasDrawer: () => hasDrawer,
    auditEmitter: { emitRaw: vi.fn() } as unknown as SaleAuditEmitter,
    now: () => '2026-12-26T08:00:00.000Z',
    newDrawerEventId: () => 'de-1',
  });
  return { dispatcher, kick };
}

/** A sale whose first print FAILED. */
function seedUnprinted(
  tenders: string,
): Parameters<ReturnType<typeof harness>['dispatcher']['dispatchOnFirstPrintSuccess']>[0] {
  seedSale(db, { sale_id: 'sale-1', tender_lines_summary_json: tenders });
  db.run(
    `INSERT INTO print_events (
       print_event_id, sale_id, outcome, purpose, render_path,
       acting_operator_id, acting_operator_session_id, duplicate_copy_sequence_number,
       failure_reason, previous_failed_print_event_ids, printed_at
     ) VALUES ('pe-1', 'sale-1', 'failure', 'first_print', 'os_print', 'op-1', 'sess-1',
       NULL, 'printer_offline', NULL, '2026-12-26T08:00:00.000Z')`,
  );
  return {
    sale_id: 'sale-1',
    tenant_id: 'tenant-1',
    branch_id: 'branch-1',
    terminal_id: 'terminal-1',
    session_id: 'sess-1',
    attribution_operator_id: 'op-1',
    tender_lines_summary_json: tenders,
    triggering_print_event_id: 'pe-1',
  };
}

const rows = (): unknown[][] => db.exec(`SELECT outcome FROM drawer_events`)[0]?.values ?? [];

describe('RTV-154 sale drawer', () => {
  it('opens once for a cash sale whose receipt failed, however often it is asked', async () => {
    const ctx = seedUnprinted(CASH);
    const { dispatcher, kick } = harness();
    expect(dispatcher.opensWithoutReceipt(CASH)).toBe(true);
    await Promise.all([
      dispatcher.dispatchOnFirstPrintSuccess(ctx),
      dispatcher.dispatchOnFirstPrintSuccess(ctx),
    ]);
    await dispatcher.dispatchOnFirstPrintSuccess(ctx);
    expect(kick).toHaveBeenCalledTimes(1);
    expect(rows()).toEqual([['opened']]);
  });

  it('writes the row it could not write on the retry, without a second pulse', async () => {
    const ctx = seedUnprinted(CASH);
    const repo = bindDrawerEventsRepository(makeSqlJsHandle(db));
    const insert = vi.spyOn(repo, 'insert').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    const { dispatcher, kick } = harness(true, repo);
    await expect(dispatcher.dispatchOnFirstPrintSuccess(ctx)).rejects.toThrow('disk full');
    await dispatcher.dispatchOnFirstPrintSuccess(ctx);
    expect(insert).toHaveBeenCalledTimes(2);
    expect(kick).toHaveBeenCalledTimes(1);
    expect(rows()).toEqual([['opened']]);
  });

  it('a card sale does not open it', async () => {
    const ctx = seedUnprinted(CARD);
    const { dispatcher, kick } = harness();
    expect(dispatcher.opensWithoutReceipt(CARD)).toBe(false);
    await dispatcher.dispatchOnFirstPrintSuccess(ctx);
    expect(kick).not.toHaveBeenCalled();
  });

  it('with no drawer, a failed print waits for the retry as before', () => {
    expect(harness(false).dispatcher.opensWithoutReceipt(CASH)).toBe(false);
  });
});
