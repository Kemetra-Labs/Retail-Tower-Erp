/**
 * RTV-100 — cash of a payment that is not finished holds the shift.
 *
 * A customer who paid part of a sale in cash has put money in the drawer that no sale carries yet.
 * Closing over it showed a false surplus, and the shift the sale landed in a false shortage. The
 * payment side here is the real one (state machines, repositories, migrations).
 */
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  freshSalesSyncDb,
  handleFor,
  initSalesSyncSql,
} from '../../sales-sync/__tests__/__helpers__/sales-sync-fixture.js';
import { createPaymentAttemptFsm } from '../../payments/fsm/payment-attempt-fsm.js';
import { createTenderLineFsm } from '../../payments/fsm/tender-line-fsm.js';
import { bindPaymentActionOutboxRepository } from '../../payments/repositories/payment-action-outbox.repository.js';
import { bindPaymentAttemptsRepository } from '../../payments/repositories/payment-attempts.repository.js';
import { bindPaymentTenderLinesRepository } from '../../payments/repositories/payment-tender-lines.repository.js';
import { createShiftCashupSources } from '../shift-cashup-sources.js';
import {
  CLOSED_AT,
  MANAGER,
  cashLine,
  managerSession,
  seedRefund,
  seedShiftSale,
  serviceHarness,
  type ServiceHarness,
} from './__helpers__/shift-cashup-service-fixture.js';
import { SCOPE } from './__helpers__/shift-sync-fixture.js';

const FLOAT = 10_000;
const PART_CASH = 5_000;
const REST = 10_000;
const ATTEMPT = 'pa-1';
const RETURN_REF = '0192f5a2-3b4c-7d8e-9f01-0000000000a1';
/** `seedShiftSale` stores `handoff-<sale id>`: the sale this payment becomes. */
const SALE = 'sale-1';

let db: SqlJsDatabase;
let harness: ServiceHarness;

beforeAll(initSalesSyncSql);
beforeEach(() => {
  db = freshSalesSyncDb();
  harness = serviceHarness(db, { varianceApprovalThresholdMinor: null });
});
afterEach(() => {
  db.close();
});

/** The payment side of the till, over the same database as the shift. */
function payments() {
  const handle = handleFor(db);
  const attempts = bindPaymentAttemptsRepository(handle);
  const lines = bindPaymentTenderLinesRepository(handle);
  const outbox = bindPaymentActionOutboxRepository(handle);
  const attemptFsm = createPaymentAttemptFsm({ db: handle, attempts, lines, outbox });
  const lineFsm = createTenderLineFsm({ db: handle, attempts, lines, outbox });
  return {
    start(over: Partial<typeof SCOPE> = {}): void {
      const scope = { ...SCOPE, ...over };
      const started = attemptFsm.start({
        payment_attempt_id: ATTEMPT,
        tenant_id: scope.tenantId,
        branch_id: scope.branchId,
        terminal_id: scope.terminalId,
        acting_operator_id: 'op-cashier-1',
        operator_session_id: 'sess-cashier-1',
        envelope_handoff_action_id: `handoff-${SALE}`,
        envelope_cart_id: 'cart-1',
        envelope_subtotal_minor: PART_CASH + REST,
        started_at: '2026-10-05T15:50:00.000Z',
        action_id: 'start',
      });
      expect(started.kind).toBe('ok');
    },
    apply(tenderType: 'cash' | 'external_card_terminal', amountMinor: number): void {
      const id = `tl-${tenderType}-${String(amountMinor)}`;
      const applied = lineFsm.apply({
        tender_line_id: id,
        payment_attempt_id: ATTEMPT,
        tender_type: tenderType,
        amount_applied_minor: amountMinor,
        attribution_operator_id: 'op-cashier-1',
        applied_at: '2026-10-05T15:51:00.000Z',
        action_id: id,
      });
      expect(applied.kind).toBe('ok');
    },
    cancel(): void {
      const cancelled = attemptFsm.cancel({
        payment_attempt_id: ATTEMPT,
        cancelled_at: '2026-10-05T15:55:00.000Z',
        action_id: 'cancel',
      });
      expect(cancelled.kind).toBe('ok');
    },
    settle(): void {
      const settled = attemptFsm.confirm({
        payment_attempt_id: ATTEMPT,
        settled_at: '2026-10-05T15:55:00.000Z',
        action_id: 'confirm',
      });
      expect(settled.kind).toBe('ok');
    },
  };
}

const held = (): number =>
  createShiftCashupSources(handleFor(db)).pendingDrawerActivity(SCOPE).heldPayments;
const HELD = expect.objectContaining({ reason: 'drawer_activity_pending' }) as Error;

describe('RTV-100: a payment holding cash', () => {
  it('refuses the close, a pay-out and the forced close; a pay-in still goes through', () => {
    const { service, state } = harness;
    const { shiftId } = service.openShift({ openingFloatMinor: FLOAT });
    const pay = payments();
    pay.start();
    pay.apply('cash', PART_CASH);
    state.clock = CLOSED_AT;

    expect(() => service.closeShift({ countedCashMinor: FLOAT + PART_CASH })).toThrow(HELD);
    expect(() =>
      service.recordCashMovement({ kind: 'pay_out', amountMinor: 100, reasonCode: 'bank_drop' }),
    ).toThrow(HELD);
    service.recordCashMovement({ kind: 'pay_in', amountMinor: 100, reasonCode: 'float_top_up' });

    // The cashier walked away; a manager signs in on the same terminal.
    state.session = managerSession();
    expect(() =>
      service.forceCloseShift({
        shiftId,
        countedCashMinor: FLOAT + PART_CASH,
        forcedReason: 'shift_abandoned',
        managerUserId: MANAGER,
        operatorSessionId: managerSession().operator_session_id,
      }),
    ).toThrow(HELD);
  });

  it('finished, then closed: this shift and the next both balance', () => {
    const { service, state } = harness;
    service.openShift({ openingFloatMinor: FLOAT });
    const pay = payments();
    pay.start();
    pay.apply('cash', PART_CASH);
    expect(() => service.closeShift({ countedCashMinor: FLOAT + PART_CASH })).toThrow(HELD);
    pay.apply('cash', REST);
    pay.settle();
    seedShiftSale(db, {
      saleId: SALE,
      finalizedAt: '2026-10-05T15:55:00.000Z',
      lines: [cashLine(PART_CASH), cashLine(REST)],
    });
    state.clock = CLOSED_AT;
    const drawer = FLOAT + PART_CASH + REST;
    expect(service.closeShift({ countedCashMinor: drawer }).varianceMinor).toBe(0);

    state.clock = '2026-10-05T16:05:00.000Z';
    service.openShift({ openingFloatMinor: drawer });
    state.clock = '2026-10-05T23:00:00.000Z';
    expect(service.closeShift({ countedCashMinor: drawer }).varianceMinor).toBe(0);
  });

  it('cancelled (the cash is handed back), then closed: the shift balances', () => {
    const { service, state } = harness;
    service.openShift({ openingFloatMinor: FLOAT });
    const pay = payments();
    pay.start();
    pay.apply('cash', PART_CASH);
    expect(held()).toBe(1);
    pay.cancel();
    expect(held()).toBe(0);
    state.clock = CLOSED_AT;
    expect(service.closeShift({ countedCashMinor: FLOAT }).varianceMinor).toBe(0);
  });

  it('with no open shift: a plain open waits; a cancel is one way out', () => {
    const { service } = harness;
    const pay = payments();
    pay.start();
    pay.apply('cash', PART_CASH);
    expect(() => service.openShift({ openingFloatMinor: FLOAT + PART_CASH })).toThrow(HELD);
    pay.cancel();
    expect(service.openShift({ openingFloatMinor: FLOAT }).shiftId).toEqual(expect.any(String));
  });

  it('a float that leaves the held cash out opens; the finished sale then balances', () => {
    const { service, state } = harness;
    const pay = payments();
    pay.start();
    pay.apply('cash', PART_CASH);
    expect(() => service.openShift({ openingFloatMinor: FLOAT, heldCashExcluded: false })).toThrow(
      HELD,
    );
    service.openShift({ openingFloatMinor: FLOAT, heldCashExcluded: true });
    // Only the open has a way past the held cash.
    expect(() => service.closeShift({ countedCashMinor: FLOAT })).toThrow(HELD);
    pay.apply('cash', REST);
    pay.settle();
    seedShiftSale(db, {
      saleId: SALE,
      finalizedAt: '2026-10-05T16:30:00.000Z',
      lines: [cashLine(PART_CASH), cashLine(REST)],
    });
    state.clock = '2026-10-05T23:00:00.000Z';
    const drawer = FLOAT + PART_CASH + REST;
    expect(service.closeShift({ countedCashMinor: drawer }).varianceMinor).toBe(0);
  });

  it('a float that leaves the held cash out still balances when the payment is cancelled', () => {
    const { service, state } = harness;
    const pay = payments();
    pay.start();
    pay.apply('cash', PART_CASH);
    service.openShift({ openingFloatMinor: FLOAT, heldCashExcluded: true });
    pay.cancel();
    state.clock = '2026-10-05T23:00:00.000Z';
    expect(service.closeShift({ countedCashMinor: FLOAT }).varianceMinor).toBe(0);
  });

  it('the confirmation skips only the held cash, not a refund payout in flight', () => {
    seedRefund(db, { returnId: 'r-1', returnRef: RETURN_REF, amountMinor: 700, paidAt: null });
    expect(() =>
      harness.service.openShift({ openingFloatMinor: FLOAT, heldCashExcluded: true }),
    ).toThrow(HELD);
  });

  it('counts the held cash over every line, net of the change of the last one', () => {
    const pay = payments();
    pay.start();
    pay.apply('cash', PART_CASH);
    pay.apply('cash', REST + 700);
    expect(createShiftCashupSources(handleFor(db)).pendingDrawerActivity(SCOPE)).toMatchObject({
      heldPayments: 1,
      heldCashMinor: PART_CASH + REST,
    });
  });

  it.each<{ label: string; run: (pay: ReturnType<typeof payments>) => void }>([
    {
      label: 'no tender yet',
      run: (pay) => {
        pay.start();
      },
    },
    {
      label: 'a card only (not drawer cash)',
      run: (pay) => {
        pay.start();
        pay.apply('external_card_terminal', PART_CASH);
      },
    },
    {
      label: 'cash on another terminal',
      run: (pay) => {
        pay.start({ terminalId: 'term-2' });
        pay.apply('cash', PART_CASH);
      },
    },
    {
      label: 'cash in another store',
      run: (pay) => {
        pay.start({ branchId: 'branch-2' });
        pay.apply('cash', PART_CASH);
      },
    },
    {
      label: 'cash of another tenant',
      run: (pay) => {
        pay.start({ tenantId: 'tenant-2' });
        pay.apply('cash', PART_CASH);
      },
    },
  ])('$label holds nothing', ({ run }) => {
    const { service, state } = harness;
    service.openShift({ openingFloatMinor: FLOAT });
    run(payments());
    expect(held()).toBe(0);
    state.clock = CLOSED_AT;
    expect(service.closeShift({ countedCashMinor: FLOAT }).varianceMinor).toBe(0);
  });
});
