/**
 * T135 — `payments.cancel` bridge handler (Wave H GREEN).
 *
 * Cancels a `started` PaymentAttempt; the FSM iterates applied lines
 * LIFO and reverses each, then transitions the attempt to `cancelled`
 * inside one SQLite transaction (FR-006B / R-13).
 *
 * The handler is the audit-emission seam: it fires one `tender.reversed`
 * event per reversed line (LIFO order — apply_order DESC), then one
 * `payment.cancelled` event. The FSM does NOT emit audits — that
 * responsibility lives at the trust boundary so a failed reverse on
 * one line does not orphan the attempt-level audit row.
 */

import { attemptActionPayload } from '../action-payload.js';
import { auditCancelledAttempt } from './cancelled-attempt-audit.js';
import { mayBeRedeemed } from '../voucher-lines.js';
import { requireOperatorSession } from '../require-operator-session.js';
import type { OperatorSessionForPayments } from '../require-operator-session.js';
import type { PaymentAttemptFsm } from '../fsm/payment-attempt-fsm.js';
import type { IdempotencyHelper } from '../idempotency.js';
import type { PaymentAuditEmitter } from '../audit-emitter.js';
import type { PaymentAttemptsRepository } from '../repositories/payment-attempts.repository.js';
import type { PaymentActionOutboxRepository } from '../repositories/payment-action-outbox.repository.js';
import type { PaymentTenderLinesRepository } from '../repositories/payment-tender-lines.repository.js';
import type { PaymentsCancelRequest, PaymentsCancelResponse } from '../../../shared/bridge-api.js';

export interface PaymentsCancelHandlerDeps {
  getCurrentSession: () => OperatorSessionForPayments | null;
  attemptsRepo: Pick<PaymentAttemptsRepository, 'findById'>;
  linesRepo: Pick<PaymentTenderLinesRepository, 'findByAttempt'>;
  paymentAttemptFsm: Pick<PaymentAttemptFsm, 'cancel'>;
  idempotency: IdempotencyHelper;
  /** RTV-102 — which lines this cancel took off, for a replay after the resolver has run. */
  outboxRepo: Pick<PaymentActionOutboxRepository, 'findByActionId'>;
  auditEmitter: Pick<
    PaymentAuditEmitter,
    'emitTenderReversed' | 'emitTenderReversalPending' | 'emitPaymentCancelled'
  >;
  /** RTV-102 — starts the resolver, which gives a used voucher back at the authority. */
  releaseVouchers?: (() => void) | undefined;
  clock: () => Date;
}

export type PaymentsCancelHandler = (req: PaymentsCancelRequest) => Promise<PaymentsCancelResponse>;

export function createPaymentsCancelHandler(
  deps: PaymentsCancelHandlerDeps,
): PaymentsCancelHandler {
  const {
    getCurrentSession,
    attemptsRepo,
    linesRepo,
    outboxRepo,
    paymentAttemptFsm,
    idempotency,
    auditEmitter,
    clock,
  } = deps;

  return async function paymentsCancel(req): Promise<PaymentsCancelResponse> {
    const session = getCurrentSession();
    if (session === null) {
      return await Promise.resolve({ kind: 'refused', reason: 'no_session' });
    }

    const row = attemptsRepo.findById(req.payment_attempt_id);
    if (row === undefined) {
      return await Promise.resolve({ kind: 'refused', reason: 'attempt_terminal' });
    }

    // Isolation/ownership gate (same posture as payments-confirm).
    const gateIsolation = requireOperatorSession({
      session,
      allowedRoles: ['cashier', 'manager', 'admin'],
      attempt: {
        operator_session_id: row.operator_session_id,
        tenant_id: row.tenant_id,
        branch_id: row.branch_id,
        terminal_id: row.terminal_id,
        state: 'started',
      },
    });
    if (gateIsolation.kind === 'refused' && gateIsolation.reason !== 'attempt_terminal') {
      return await Promise.resolve({ kind: 'refused', reason: gateIsolation.reason });
    }

    const reservation = idempotency.checkOrReserve({
      action_id: req.idempotency_key,
      payment_attempt_id: req.payment_attempt_id,
      tender_line_id: null,
      action_kind: 'payment.cancel',
      payload: attemptActionPayload(req),
      acting_operator_id: row.acting_operator_id,
      created_at: clock().toISOString(),
    });

    if (reservation.kind === 'mismatch') {
      return await Promise.resolve({ kind: 'refused', reason: 'idempotency_payload_mismatch' });
    }

    if (reservation.kind === 'replay') {
      // Reconstruct from row state. `state='cancelled'` and `cancelled_at`
      // always co-occur (data-model §"PaymentAttempt" Invariant 2). The
      // reversed_tender_line_ids list is rebuilt from the lines repo, sorted
      // LIFO (apply_order DESC) to match the FSM's original sweep order.
      //
      // Only lines THIS cancel took off belong in the answer: the FSM records
      // each one under the derived action id `<cancel key>:rev:<line id>`, so a
      // line a cashier reversed manually beforehand (its own action id) is
      // left out, exactly as in the original response (RT-304 review).
      // RTV-102: read from the outbox, which nothing rewrites; the resolver
      // moves a pending line on, and the first answer said pending.
      if (row.state === 'cancelled' && row.cancelled_at !== null) {
        const taken = linesRepo
          .findByAttempt(req.payment_attempt_id)
          .filter(
            (l) =>
              outboxRepo.findByActionId(`${req.idempotency_key}:rev:${l.tender_line_id}`) !==
              undefined,
          )
          .sort((a, b) => b.apply_order - a.apply_order);
        const reversed = taken.filter((l) => !mayBeRedeemed(l)).map((l) => l.tender_line_id);
        const pending = taken.filter(mayBeRedeemed).map((l) => l.tender_line_id);
        return await Promise.resolve({
          kind: 'ok',
          cancelled_at: row.cancelled_at,
          reversed_tender_line_ids: reversed,
          reversal_pending_tender_line_ids: pending,
        });
      }
      return await Promise.resolve({ kind: 'refused', reason: 'internal_error' });
    }

    if (row.state !== 'started') {
      return await Promise.resolve({ kind: 'refused', reason: 'attempt_terminal' });
    }

    const cancelled_at = clock().toISOString();
    const fsmOutcome = paymentAttemptFsm.cancel({
      payment_attempt_id: req.payment_attempt_id,
      cancelled_at,
      action_id: req.idempotency_key,
    });

    if (fsmOutcome.kind === 'refused') {
      return await Promise.resolve({ kind: 'refused', reason: fsmOutcome.reason });
    }

    // Per-line audits in LIFO order (matches FSM sweep), then the attempt's own. The handler reads
    // the lines AFTER the FSM transaction so each line's state reflects the
    // committed transition.
    auditCancelledAttempt({
      auditEmitter,
      row,
      linesAfter: linesRepo.findByAttempt(req.payment_attempt_id),
      reversed_tender_line_ids: fsmOutcome.reversed_tender_line_ids,
      reversal_pending_tender_line_ids: fsmOutcome.reversal_pending_tender_line_ids,
      cancelled_at: fsmOutcome.cancelled_at,
      session_id: session.operator_session_id,
    });
    if (fsmOutcome.reversal_pending_tender_line_ids.length > 0) deps.releaseVouchers?.();

    return await Promise.resolve({
      kind: 'ok',
      cancelled_at: fsmOutcome.cancelled_at,
      reversed_tender_line_ids: fsmOutcome.reversed_tender_line_ids,
      reversal_pending_tender_line_ids: fsmOutcome.reversal_pending_tender_line_ids,
    });
  };
}
