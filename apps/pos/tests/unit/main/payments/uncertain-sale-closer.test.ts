/**
 * RTV-116 (design 32 §4.8) — the closer throws on any refusal, so the caller's transaction (the
 * manager's approval and the cart void) rolls back with it. The full closure over real tables is
 * in `tests/integration/main/recovery/manager-recovery.e2e.test.ts`.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  createUncertainSaleCloser,
  type UncertainSaleCloserDeps,
} from '../../../../src/main/payments/uncertain-sale-closer.js';
import type { PaymentAttemptRow } from '../../../../src/main/payments/repositories/payment-attempts.repository.js';
import type { PaymentTenderLineRow } from '../../../../src/main/payments/repositories/payment-tender-lines.repository.js';

const INPUT = {
  payment_attempt_id: 'pa-1',
  closed_at: '2026-12-24T10:00:00.000Z',
  action_id: 'act-1',
  session_id: 'manager-session',
};
const ATTEMPT = {
  payment_attempt_id: 'pa-1',
  tenant_id: 't1',
  branch_id: 'b1',
  terminal_id: 'terminal-1',
  acting_operator_id: 'op-owner',
  envelope_cart_id: 'cart-1',
  envelope_handoff_action_id: 'h-1',
} as PaymentAttemptRow;
const HELD = { tender_line_id: 'tl-card', amount_applied_minor: 7_000 } as PaymentTenderLineRow;

function closer(over: {
  attempt?: PaymentAttemptRow | undefined;
  held?: PaymentTenderLineRow | undefined;
  cancel?: ReturnType<UncertainSaleCloserDeps['paymentAttemptFsm']['cancel']>;
}) {
  const cancel = vi.fn<UncertainSaleCloserDeps['paymentAttemptFsm']['cancel']>(
    () =>
      over.cancel ?? {
        kind: 'ok',
        reversed_tender_line_ids: [],
        reversal_pending_tender_line_ids: [],
        cancelled_at: INPUT.closed_at,
      },
  );
  const emitPaymentCancelled = vi.fn();
  const close = createUncertainSaleCloser({
    attemptsRepo: { findById: () => over.attempt },
    linesRepo: { findByAttempt: () => [] },
    tenderLineFsm: { closeHeldCardInTransaction: () => over.held },
    paymentAttemptFsm: { cancel },
    auditEmitter: {
      emitTenderReversed: vi.fn(),
      emitTenderReversalPending: vi.fn(),
      emitPaymentCancelled,
    },
  });
  return { close, cancel, emitPaymentCancelled };
}

describe('createUncertainSaleCloser', () => {
  it('answers the amount it closed and audits the cancel under the manager’s session', () => {
    const { close, emitPaymentCancelled } = closer({ attempt: ATTEMPT, held: HELD });
    expect(close(INPUT)).toBe(7_000);
    expect(emitPaymentCancelled).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ payment_attempt_id: 'pa-1', session_id: 'manager-session' }),
    );
  });

  it.each([
    ['the payment is unknown', { held: HELD }],
    ['it holds no unrecorded charge', { attempt: ATTEMPT }],
  ])('throws and cancels nothing when %s', (_name, over) => {
    const { close, cancel, emitPaymentCancelled } = closer(over);
    expect(() => close(INPUT)).toThrow(/no unrecorded card charge/);
    expect(cancel).not.toHaveBeenCalled();
    expect(emitPaymentCancelled).not.toHaveBeenCalled();
  });

  it('throws when the cancel is refused, and audits nothing', () => {
    const { close, emitPaymentCancelled } = closer({
      attempt: ATTEMPT,
      held: HELD,
      cancel: { kind: 'refused', reason: 'attempt_terminal' },
    });
    expect(() => close(INPUT)).toThrow(/cancel refused \(attempt_terminal\)/);
    expect(emitPaymentCancelled).not.toHaveBeenCalled();
  });
});
