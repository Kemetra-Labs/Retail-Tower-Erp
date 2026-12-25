/**
 * RTV-101 — a close names the void cash inside its refund total, and waits until Backend-Core is
 * known to take those fields.
 *
 *   • wire: both lists always sent, empty when there was none; ids lower case, amounts in the shift's
 *     currency, the contract's limits held, the largest body under Backend-Core's 100 kB;
 *   • hold: a close with the lists is not sent below `pos_contract_revision` 6, with no time bound,
 *     whatever its path; the refund hold's clock does not run meanwhile; an older build's close
 *     without the lists goes out as before;
 *   • memory: an accepted close with the lists proves it after a restart, until a reply says less;
 *   • the status counts such a close apart, so a manager sees what it waits for.
 */
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  freshSalesSyncDb,
  handleFor,
  initSalesSyncSql,
} from '../../sales-sync/__tests__/__helpers__/sales-sync-fixture.js';
import { createShiftCashupRepo, type ShiftCashupRepo } from '../shift-cashup-repo.js';
import { createShiftCashupStatusReader } from '../shift-cashup-status.js';
import type { ShiftSyncClient, ShiftSyncResult } from '../shift-sync-client.js';
import {
  CLOSE_HOLD_BOUND_MS,
  createShiftSyncEngine,
  type ShiftSyncEngineDeps,
} from '../shift-sync-engine.js';
import {
  VOID_CASH_MIN_REVISION,
  carriesVoidCash,
  createVoidCashAccepted,
} from '../shift-void-cash-hold.js';
import {
  ShiftFactInvalidError,
  buildCloseShiftRequest,
  buildForcedCloseShiftRequest,
  envelopeRequestOf,
  type CashVoidExceptionLine,
  type ShiftCloseFact,
} from '../shift-wire.js';
import {
  CLOSE,
  NOW,
  OPEN,
  OTHER_TERMINAL,
  PAY_IN,
  SCOPE,
  recordWholeShift,
  stateOf,
} from './__helpers__/shift-sync-fixture.js';

const id = (n: number): string => `0192f5a2-3b4c-7d8e-9f01-${n.toString(16).padStart(12, '0')}`;
const EXCEPTION: CashVoidExceptionLine = {
  saleExternalId: 'pos-pulse:handoff-1',
  amountMinor: 4_000,
  reason: 'void_refused',
  paidAt: '2026-10-05T12:00:00.000Z',
  approvalId: id(1),
  approvedByUserId: id(2),
  requestedByUserId: id(3),
};

function bodyOf(change: Partial<ShiftCloseFact>, currencyCode = 'EGP'): Record<string, unknown> {
  const { request } = buildCloseShiftRequest({ currencyCode, fact: { ...CLOSE, ...change } });
  return JSON.parse(request.body) as Record<string, unknown>;
}

describe('the close body', () => {
  it('always carries both lists, empty when no void cash left the drawer', () => {
    expect(bodyOf({})).toMatchObject({ cashVoidPayouts: [], cashVoidExceptions: [] });
  });

  it('writes each line as the contract does, the same on every path', () => {
    const fact = {
      ...CLOSE,
      cashVoidPayouts: [{ voidRef: id(10).toUpperCase(), amountMinor: 1_500 }],
      cashVoidExceptions: [EXCEPTION],
    };
    const lists = {
      cashVoidPayouts: [{ voidRef: id(10), amount: '15.00' }],
      cashVoidExceptions: [
        {
          saleExternalId: 'pos-pulse:handoff-1',
          amount: '40.00',
          reason: 'void_refused',
          paidAt: EXCEPTION.paidAt,
          approvalId: id(1),
          approvedByUserId: id(2),
          requestedByUserId: id(3),
        },
      ],
    };
    const device = buildCloseShiftRequest({ currencyCode: 'EGP', fact }).request;
    const forced = buildForcedCloseShiftRequest({
      currencyCode: 'EGP',
      fact,
      forcedReason: 'cashier_left',
    }).request;
    for (const body of [device.body, forced.body, envelopeRequestOf(device).body]) {
      expect(JSON.parse(body)).toMatchObject(lists);
      expect(carriesVoidCash(body)).toBe(true);
    }
  });

  it('writes amounts with the shift currency’s own digits', () => {
    expect(
      bodyOf({ cashVoidPayouts: [{ voidRef: id(1), amountMinor: 1_500 }] }, 'KWD'),
    ).toMatchObject({ cashVoidPayouts: [{ amount: '1.500' }] });
  });

  const payouts = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ voidRef: id(i), amountMinor: 1 }));
  const exceptions = (n: number) => Array.from({ length: n }, () => EXCEPTION);

  it.each([
    ['501 payouts', { cashVoidPayouts: payouts(501) }, 'invalid_void_cash'],
    ['51 exceptions', { cashVoidExceptions: exceptions(51) }, 'invalid_void_cash'],
    [
      'the same void twice',
      { cashVoidPayouts: [...payouts(1), ...payouts(1)] },
      'invalid_void_cash',
    ],
    [
      'an external id over 64 characters',
      { cashVoidExceptions: [{ ...EXCEPTION, saleExternalId: 'x'.repeat(65) }] },
      'invalid_void_cash',
    ],
    [
      'a payout of nothing',
      { cashVoidPayouts: [{ voidRef: id(1), amountMinor: 0 }] },
      'invalid_amount',
    ],
    [
      'a void id that is no UUID',
      { cashVoidPayouts: [{ voidRef: 'v1', amountMinor: 1 }] },
      'invalid_id',
    ],
  ] as const)('refuses %s', (_name, change, reason) => {
    let refused: unknown;
    try {
      bodyOf(change);
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(ShiftFactInvalidError);
    expect(refused).toMatchObject({ reason });
  });

  it('stays under 100 kB at every limit at once', () => {
    const body = JSON.stringify(
      bodyOf({
        cashRefundReturnRefs: Array.from({ length: 1_000 }, (_, i) => id(i)),
        cashVoidPayouts: payouts(500).map((line) => ({ ...line, amountMinor: 99_999_999 })),
        cashVoidExceptions: exceptions(50).map((line) => ({
          ...line,
          amountMinor: 99_999_999,
          reason: 'payout_window_closed',
          saleExternalId: `pos-pulse:${id(1)}`,
        })),
      }),
    );
    expect(Buffer.byteLength(body)).toBeLessThan(100 * 1024);
  });
});

describe('sending a close that names its void cash', () => {
  let db: SqlJsDatabase;
  let repo: ShiftCashupRepo;
  let revision: number | null;
  let clock: number;
  let sent: string[];
  let answer: ShiftSyncResult;

  beforeAll(async () => {
    await initSalesSyncSql();
  });

  beforeEach(() => {
    db = freshSalesSyncDb();
    repo = createShiftCashupRepo(handleFor(db));
    revision = null;
    clock = Date.parse(NOW);
    sent = [];
    answer = { kind: 'ok' };
  });

  afterEach(() => {
    db.close();
  });

  const accepted = () =>
    createVoidCashAccepted({ db: handleFor(db), lastRevision: () => revision });

  /** One tick of a new engine (a restart keeps nothing in memory). */
  function engine(over: Partial<ShiftSyncEngineDeps> = {}) {
    const send = (input: { fact: { requestBody: string } }) => {
      sent.push(input.fact.requestBody);
      return Promise.resolve(answer);
    };
    const client: ShiftSyncClient = {
      openShift: () => Promise.resolve({ kind: 'ok' }),
      recordCashMovement: () => Promise.resolve({ kind: 'ok' }),
      closeShift: send,
      sendEnvelope: send,
    };
    return createShiftSyncEngine({
      client,
      repo,
      tenantId: SCOPE.tenantId,
      branchId: SCOPE.branchId,
      resolveTerminalId: () => SCOPE.terminalId,
      now: () => new Date(clock).toISOString(),
      voidCashAccepted: accepted(),
      ...over,
    });
  }

  async function tick(target = engine()) {
    const admission = target.runTickOnce();
    if (admission.kind !== 'started') throw new Error('fixture: a tick was running');
    return admission.completed;
  }

  it.each([null, VOID_CASH_MIN_REVISION - 1])(
    'holds the close at revision %s, however long, and changes nothing',
    async (seen) => {
      revision = seen;
      recordWholeShift({ repo });
      const onVoidCashHeld = vi.fn();
      const running = engine({ onVoidCashHeld });
      const before = await tick(running);
      expect(before).toEqual({ sent: 2, stop: { kind: 'close_awaiting_server', seq: 3 } });
      const held = stateOf({ db, seq: 3 });
      clock += 30 * 24 * 60 * 60_000;
      expect((await tick(running)).stop).toEqual({ kind: 'close_awaiting_server', seq: 3 });
      expect(stateOf({ db, seq: 3 })).toEqual(held);
      expect(held).toMatchObject({ sync_status: 'pending', attempt_count: 0 });
      expect(onVoidCashHeld).toHaveBeenCalledTimes(2);
      expect(sent).toEqual([]);
    },
  );

  it('sends the stored bytes once revision 6 is seen', async () => {
    recordWholeShift({ repo });
    await tick();
    const stored = db.exec('SELECT request_body FROM shift_sync_outbox WHERE seq = 3')[0]
      ?.values[0]?.[0];
    revision = VOID_CASH_MIN_REVISION;
    expect((await tick()).stop).toEqual({ kind: 'idle' });
    expect(sent).toEqual([stored]);
  });

  it('holds a manager’s forced close the same way', async () => {
    repo.recordOpen({ scope: SCOPE, fact: OPEN, now: NOW });
    repo.recordMovement({ scope: SCOPE, fact: PAY_IN, now: NOW });
    repo.recordForcedClose({ scope: SCOPE, fact: CLOSE, forcedReason: 'cashier_left', now: NOW });
    expect((await tick()).stop).toEqual({ kind: 'close_awaiting_server', seq: 3 });
    revision = VOID_CASH_MIN_REVISION;
    expect((await tick()).stop).toEqual({ kind: 'idle' });
    expect(sent).toHaveLength(1);
  });

  it('never holds a close an older build recorded without the lists', async () => {
    recordWholeShift({ repo });
    const old = JSON.stringify({ closeKind: 'normal' });
    const oldRepo: ShiftSyncEngineDeps['repo'] = {
      nextFact: (query) => {
        const next = repo.nextFact(query);
        return next.kind === 'due' && next.fact.factKind === 'close'
          ? { kind: 'due', fact: { ...next.fact, requestBody: old } }
          : next;
      },
      markSynced: (input) => repo.markSynced(input),
      recordRetry: (input) => repo.recordRetry(input),
      markDeadLetter: (input) => repo.markDeadLetter(input),
      recordManagerClosure: (input) => repo.recordManagerClosure(input),
    };
    expect((await tick(engine({ repo: oldRepo }))).stop).toEqual({ kind: 'idle' });
    expect(sent).toEqual([old]);
  });

  it('does not use up the refund hold while it waits for the server', async () => {
    recordWholeShift({ repo });
    const running = engine({ unacknowledgedRefundExecutions: () => 1 });
    for (let at = 0; at <= 2 * CLOSE_HOLD_BOUND_MS; at += 60_000) {
      await tick(running);
      clock += 60_000;
    }
    revision = VOID_CASH_MIN_REVISION;
    expect((await tick(running)).stop).toEqual({ kind: 'close_held', seq: 3 });
  });

  it('dead-letters a refused void payout line by its own reason', async () => {
    revision = VOID_CASH_MIN_REVISION;
    recordWholeShift({ repo });
    answer = { kind: 'rejected', reason: 'void_payout_invalid' };
    expect((await tick()).stop).toMatchObject({ kind: 'blocked', seq: 3 });
    expect(stateOf({ db, seq: 3 })).toMatchObject({ dead_letter_reason: 'void_payout_invalid' });
  });

  it('remembers across a restart that this server accepted the lists, per terminal', async () => {
    expect(accepted()(SCOPE)).toBe(false);
    recordWholeShift({ repo });
    expect(accepted()(SCOPE)).toBe(false);
    revision = VOID_CASH_MIN_REVISION;
    await tick();
    // The restart: no heartbeat reply yet in this run.
    revision = null;
    expect(accepted()(SCOPE)).toBe(true);
    expect(accepted()(OTHER_TERMINAL)).toBe(false);
    // A rolled-back server says so itself.
    revision = VOID_CASH_MIN_REVISION - 1;
    expect(accepted()(SCOPE)).toBe(false);
  });

  it('shows the held close apart in the status, then as pending', () => {
    recordWholeShift({ repo });
    const status = createShiftCashupStatusReader(handleFor(db), accepted());
    expect(status.read({ scope: SCOPE, now: NOW }).queue).toMatchObject({
      pending: 2,
      serverPending: 1,
    });
    revision = VOID_CASH_MIN_REVISION;
    expect(status.read({ scope: SCOPE, now: NOW }).queue).toMatchObject({
      pending: 3,
      serverPending: 0,
    });
  });
});
