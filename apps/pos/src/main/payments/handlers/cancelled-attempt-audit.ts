import type { PaymentAuditEmitter } from '../audit-emitter.js';
import type { PaymentAttemptRow } from '../repositories/payment-attempts.repository.js';
import type { PaymentTenderLineRow } from '../repositories/payment-tender-lines.repository.js';

/**
 * The audit rows of a cancelled attempt: one `tender.reversed` per line the cancel reversed, in
 * the FSM's LIFO order, one `tender.reversal_pending` per voucher on its way back (RTV-102), then
 * the attempt-level `payment.cancelled`. Shared by `payments.cancel`
 * and a manager's close of an uncertain card sale (RTV-116).
 */
export function auditCancelledAttempt(input: {
  auditEmitter: Pick<
    PaymentAuditEmitter,
    'emitTenderReversed' | 'emitTenderReversalPending' | 'emitPaymentCancelled'
  >;
  row: PaymentAttemptRow;
  /** The attempt's lines, read AFTER the cancel, so each reflects its reversal. */
  linesAfter: readonly PaymentTenderLineRow[];
  reversed_tender_line_ids: readonly string[];
  reversal_pending_tender_line_ids: readonly string[];
  cancelled_at: string;
  session_id: string;
}): void {
  const { auditEmitter, row, linesAfter, cancelled_at, session_id } = input;
  const context = {
    attribution_operator_id: row.acting_operator_id,
    tenant_id: row.tenant_id,
    branch_id: row.branch_id,
    originating_terminal_id: row.terminal_id,
    session_id,
  };
  const lineById = new Map(linesAfter.map((l) => [l.tender_line_id, l]));
  for (const tender_line_id of input.reversed_tender_line_ids) {
    const line = lineById.get(tender_line_id);
    if (line === undefined) continue; // defence — FSM returned an unknown id
    auditEmitter.emitTenderReversed({
      ...context,
      tender_line_id,
      payment_attempt_id: row.payment_attempt_id,
      tender_type: line.tender_type,
      ...(line.external_method == null ? {} : { external_method: line.external_method }),
      reversed_at: cancelled_at,
      // FR-008 / contract §"payments.cancel" — external_card_terminal
      // reversal cannot push the void to the terminal hardware itself,
      // so the cashier-facing UX needs the manual-void reminder. Cash
      // reversal carries no till-impact event in Slice 3 (AD-9 / OQ-DRW
      // deferred).
      manual_void_required: line.tender_type === 'external_card_terminal',
    });
  }
  for (const tender_line_id of input.reversal_pending_tender_line_ids) {
    auditEmitter.emitTenderReversalPending({
      ...context,
      tender_line_id,
      payment_attempt_id: row.payment_attempt_id,
      tender_type: 'internal_voucher',
      reversal_pending_since: cancelled_at,
    });
  }
  // Attempt-level audit fires last so the audit log records every line
  // transition before the attempt terminal-state.
  auditEmitter.emitPaymentCancelled({
    ...context,
    payment_attempt_id: row.payment_attempt_id,
    cart_id: row.envelope_cart_id,
    handoff_action_id: row.envelope_handoff_action_id,
    cancelled_at,
  });
}
