/**
 * RTV-100 — cash taken by a payment that is not finished is in the drawer, but
 * no cash-up source reads it until the sale is finalized. While it is there the
 * till's shift can neither close, nor pay out, nor open; the status counts it.
 *
 * The payments are driven through the real 006 state machines over the full
 * migration stack.
 */
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createPaymentAttemptFsm } from '../../payments/fsm/payment-attempt-fsm.js';
import { createTenderLineFsm } from '../../payments/fsm/tender-line-fsm.js';
import { bindPaymentActionOutboxRepository } from '../../payments/repositories/payment-action-outbox.repository.js';
import { bindPaymentAttemptsRepository } from '../../payments/repositories/payment-attempts.repository.js';
import { bindPaymentTenderLinesRepository } from '../../payments/repositories/payment-tender-lines.repository.js';
import {
  freshSalesSyncDb,
  handleFor,
  initSalesSyncSql,
} from '../../sales-sync/__tests__/__helpers__/sales-sync-fixture.js';
import { createShiftCashupBridge } from '../shift-cashup-bridge.js';
import { createShiftCashupSources } from '../shift-cashup-sources.js';
import { ShiftCashupRefusedError, type ShiftCashupService } from '../shift-cashup-service.js';
import {
  CLOSED_AT,
  MANAGER,
  CASHIER_SESSION_ID,
  cashLine,
  msAfter,
  seedShiftSale,
  serviceHarness,
  type ServiceHarness,
} from './__helpers__/shift-cashup-service-fixture.js';
import { SCOPE } from './__helpers__/shift-sync-fixture.js';

const FLOAT = 10_000;
const TOTAL = 15_000;
const FIRST_CASH = 5_000;

let db: SqlJsDatabase;
let harness: ServiceHarness;
let service: ShiftCashupService;
let ids = 0;

beforeAll(async () => {
  await initSalesSyncSql();
});

beforeEach(() => {
  db = freshSalesSyncDb();
  harness = serviceHarness(db);
  service = harness.service;
  ids = 0;
});

afterEach(() => {
  db.close();
});

/** The till's payment state machines over the same database as the shift. */
function payments() {
  const handle = handleFor(db);
  const deps = {
    db: handle,
    attempts: bindPaymentAttemptsRepository(handle),
    lines: bindPaymentTenderLinesRepository(handle),
    outbox: bindPaymentActionOutboxRepository(handle),
  };
  return { attempt: createPaymentAttemptFsm(deps), tender: createTenderLineFsm(deps) };
}

const nextId = (prefix: string): string => {
  ids += 1;
  return `${prefix}-${String(ids)}`;
};

/** A started attempt for sale `saleId` on this terminal. */
function startPayment(saleId: string, subtotal = TOTAL): string {
  const payment_attempt_id = `attempt-${saleId}`;
  const outcome = payments().attempt.start({
    payment_attempt_id,
    tenant_id: SCOPE.tenantId,
    branch_id: SCOPE.branchId,
    terminal_id: SCOPE.terminalId,
    acting_operator_id: 'op-cashier-1',
    operator_session_id: CASHIER_SESSION_ID,
    envelope_handoff_action_id: `handoff-${saleId}`,
    envelope_cart_id: `cart-${saleId}`,
    envelope_subtotal_minor: subtotal,
    started_at: harness.state.clock,
    action_id: nextId('start'),
  });
  if (outcome.kind !== 'ok') throw new Error(`fixture: start ${outcome.reason}`);
  return payment_attempt_id;
}

function take(
  payment_attempt_id: string,
  tender_type: 'cash' | 'external_card_terminal',
  amount: number,
): string {
  const tender_line_id = nextId('line');
  const outcome = payments().tender.apply({
    tender_line_id,
    payment_attempt_id,
    tender_type,
    amount_applied_minor: amount,
    attribution_operator_id: 'op-cashier-1',
    applied_at: harness.state.clock,
    action_id: nextId('apply'),
  });
  if (outcome.kind !== 'ok') throw new Error(`fixture: apply ${outcome.reason}`);
  return tender_line_id;
}

function cancelPayment(payment_attempt_id: string): void {
  const outcome = payments().attempt.cancel({
    payment_attempt_id,
    cancelled_at: harness.state.clock,
    action_id: nextId('cancel'),
  });
  if (outcome.kind !== 'ok') throw new Error(`fixture: cancel ${outcome.reason}`);
}

/** Settle the attempt and finalize its sale, as confirm + the 008 listener do. */
function completeSale(saleId: string, payment_attempt_id: string): void {
  const outcome = payments().attempt.confirm({
    payment_attempt_id,
    settled_at: harness.state.clock,
    action_id: nextId('confirm'),
  });
  if (outcome.kind !== 'ok') throw new Error(`fixture: confirm ${outcome.reason}`);
  seedShiftSale(db, { saleId, finalizedAt: harness.state.clock, lines: [cashLine(TOTAL)] });
}

function forceFail(payment_attempt_id: string): void {
  const outcome = payments().attempt.forceFail({
    payment_attempt_id,
    force_failed_at: harness.state.clock,
    manager_operator_id: 'op-manager-1',
    action_id: nextId('force'),
  });
  if (outcome.kind !== 'ok') throw new Error(`fixture: force-fail ${outcome.reason}`);
}

function refusalOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof ShiftCashupRefusedError) return error.reason;
    throw error;
  }
  return 'not_refused';
}

function pendingHeld(): number {
  return createShiftCashupSources(handleFor(db)).pendingDrawerActivity(SCOPE).heldPayments;
}

/** A shift open, a sale of 150.00 with 50.00 cash taken, at closing time. */
function heldSale(): string {
  service.openShift({ openingFloatMinor: FLOAT });
  const attempt = startPayment('sale-1');
  take(attempt, 'cash', FIRST_CASH);
  harness.state.clock = CLOSED_AT;
  return attempt;
}

describe('RTV-100 — a payment that holds cash keeps the drawer unsettled', () => {
  it('refuses the close, so neither shift shows a variance that is not there', () => {
    const attempt = heldSale();
    const drawer = FLOAT + FIRST_CASH;

    expect(refusalOf(() => service.closeShift({ countedCashMinor: drawer }))).toBe(
      'held_payment_cash',
    );

    take(attempt, 'cash', TOTAL - FIRST_CASH);
    completeSale('sale-1', attempt);
    const first = service.closeShift({ countedCashMinor: FLOAT + TOTAL });
    expect(first.varianceMinor).toBe(0);

    harness.state.clock = msAfter(CLOSED_AT);
    service.openShift({ openingFloatMinor: FLOAT + TOTAL });
    const second = service.closeShift({ countedCashMinor: FLOAT + TOTAL });
    expect(second.varianceMinor).toBe(0);
  });

  it('closes after the payment is cancelled and the cash handed back', () => {
    const attempt = heldSale();
    cancelPayment(attempt);
    expect(service.closeShift({ countedCashMinor: FLOAT }).varianceMinor).toBe(0);
  });

  it('refuses a pay-out and the approver check while cash is held', async () => {
    heldSale();
    expect(
      refusalOf(() =>
        service.recordCashMovement({ kind: 'pay_out', amountMinor: 1, reasonCode: 'other' }),
      ),
    ).toBe('held_payment_cash');
    await expect(
      service.verifyApprover({ countedCashMinor: 1, managerRef: 'ref', managerPin: '246810' }),
    ).rejects.toMatchObject({ reason: 'held_payment_cash' });
  });

  it('refuses a forced close while cash is held', () => {
    heldSale();
    const shiftId = String(db.exec('SELECT shift_id FROM shift_cashup_opens')[0]?.values[0]?.[0]);
    expect(
      refusalOf(() =>
        service.forceCloseShift({
          shiftId,
          countedCashMinor: FLOAT + FIRST_CASH,
          forcedReason: 'cashier_left',
          managerUserId: MANAGER,
          operatorSessionId: CASHIER_SESSION_ID,
        }),
      ),
    ).toBe('held_payment_cash');
  });

  it('refuses an open over held cash until the float is confirmed to exclude it', () => {
    // The shift was already closed (on the server, or by an earlier build).
    const attempt = startPayment('sale-1');
    take(attempt, 'cash', FIRST_CASH);
    expect(refusalOf(() => service.openShift({ openingFloatMinor: FLOAT }))).toBe(
      'held_payment_cash',
    );

    service.openShift({ openingFloatMinor: FLOAT, heldCashExcluded: true });
    harness.state.clock = CLOSED_AT;
    take(attempt, 'cash', TOTAL - FIRST_CASH);
    completeSale('sale-1', attempt);
    expect(service.closeShift({ countedCashMinor: FLOAT + TOTAL }).varianceMinor).toBe(0);
  });

  it('a float that excluded held cash still closes at zero when the payment is cancelled', () => {
    const attempt = startPayment('sale-1');
    take(attempt, 'cash', FIRST_CASH);
    service.openShift({ openingFloatMinor: FLOAT, heldCashExcluded: true });
    harness.state.clock = CLOSED_AT;
    cancelPayment(attempt);
    expect(service.closeShift({ countedCashMinor: FLOAT }).varianceMinor).toBe(0);
  });

  it('reports the held cash net of change', () => {
    service.openShift({ openingFloatMinor: FLOAT });
    const attempt = startPayment('sale-1');
    take(attempt, 'cash', TOTAL + 700);
    const sources = createShiftCashupSources(handleFor(db));
    expect(sources.pendingDrawerActivity(SCOPE)).toMatchObject({
      heldPayments: 1,
      heldCashMinor: TOTAL,
    });
  });

  it('does not hold the till for a force-failed attempt', () => {
    // No shipped path creates one holding cash, and no screen can release it.
    const attempt = heldSale();
    forceFail(attempt);
    expect(pendingHeld()).toBe(0);
  });

  it.each([
    ['no tender at all', () => undefined],
    ['a card line only', (attempt: string) => take(attempt, 'external_card_terminal', 5_000)],
  ])('does not hold the close for an attempt with %s', (_name, tender) => {
    service.openShift({ openingFloatMinor: FLOAT });
    tender(startPayment('sale-1'));
    harness.state.clock = CLOSED_AT;
    expect(pendingHeld()).toBe(0);
    expect(service.closeShift({ countedCashMinor: FLOAT }).varianceMinor).toBe(0);
  });

  it('does not count another terminal’s held payment', () => {
    heldSale();
    const other = createShiftCashupSources(handleFor(db)).pendingDrawerActivity({
      ...SCOPE,
      terminalId: 'term-other',
    });
    expect(other.heldPayments).toBe(0);
    expect(pendingHeld()).toBe(1);
  });
});

describe('the bridge over held cash', () => {
  const bridge = () =>
    createShiftCashupBridge({
      service,
      enrollment: { enroll: () => Promise.resolve(), revoke: () => Promise.resolve() },
      logger: { info: () => undefined, warn: () => undefined },
    });

  it('refuses a plain open and opens when the float leaves the cash out', async () => {
    take(startPayment('sale-1'), 'cash', FIRST_CASH);
    await expect(bridge().open({ openingFloatMinor: FLOAT })).resolves.toEqual({
      kind: 'refused',
      reason: 'held_payment_cash',
    });
    await expect(
      bridge().open({ openingFloatMinor: FLOAT, heldCashExcluded: true }),
    ).resolves.toMatchObject({ kind: 'opened' });
  });
});
