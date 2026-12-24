/**
 * RTV-116 (design 32 §4.8) — the payment side of a manager closing a sale whose card charge the
 * till could not record: the held charge is refused, every recorded tender is handed back by the
 * ordinary cancel, and the attempt ends `cancelled`.
 *
 * It runs inside the caller's transaction, with the manager's approval and the cart void, and
 * throws on any refusal, so the sale is closed whole or not at all.
 */
import type { PaymentAuditEmitter } from './audit-emitter.js';
import type { PaymentAttemptFsm } from './fsm/payment-attempt-fsm.js';
import type { TenderLineFsm } from './fsm/tender-line-fsm.js';
import { auditCancelledAttempt } from './handlers/cancelled-attempt-audit.js';
import type { PaymentAttemptsRepository } from './repositories/payment-attempts.repository.js';
import type { PaymentTenderLinesRepository } from './repositories/payment-tender-lines.repository.js';

export interface UncertainSaleCloserDeps {
  attemptsRepo: Pick<PaymentAttemptsRepository, 'findById'>;
  linesRepo: Pick<PaymentTenderLinesRepository, 'findByAttempt'>;
  tenderLineFsm: Pick<TenderLineFsm, 'closeHeldCardInTransaction'>;
  paymentAttemptFsm: Pick<PaymentAttemptFsm, 'cancel'>;
  auditEmitter: Pick<
    PaymentAuditEmitter,
    'emitTenderReversed' | 'emitTenderReversalPending' | 'emitPaymentCancelled'
  >;
}

interface CloseUncertainSaleInput {
  payment_attempt_id: string;
  closed_at: string;
  action_id: string;
  /** The closing manager's session, for the audit rows. */
  session_id: string;
}

/** Answers the uncertain amount it closed, in minor units. */
export type UncertainSaleCloser = (input: CloseUncertainSaleInput) => number;

export function createUncertainSaleCloser(deps: UncertainSaleCloserDeps): UncertainSaleCloser {
  return function close({ payment_attempt_id, closed_at, action_id, session_id }) {
    const row = deps.attemptsRepo.findById(payment_attempt_id);
    const held = deps.tenderLineFsm.closeHeldCardInTransaction({
      payment_attempt_id,
      closed_at,
      action_id: `${action_id}:card`,
    });
    if (row === undefined || held === undefined) {
      throw new Error('uncertain-sale-closer: no unrecorded card charge to close');
    }
    const cancelled = deps.paymentAttemptFsm.cancel({
      payment_attempt_id,
      cancelled_at: closed_at,
      action_id,
    });
    if (cancelled.kind === 'refused') {
      throw new Error(`uncertain-sale-closer: cancel refused (${cancelled.reason})`);
    }
    auditCancelledAttempt({
      auditEmitter: deps.auditEmitter,
      row,
      linesAfter: deps.linesRepo.findByAttempt(payment_attempt_id),
      reversed_tender_line_ids: cancelled.reversed_tender_line_ids,
      reversal_pending_tender_line_ids: cancelled.reversal_pending_tender_line_ids,
      cancelled_at: cancelled.cancelled_at,
      session_id,
    });
    return held.amount_applied_minor;
  };
}
