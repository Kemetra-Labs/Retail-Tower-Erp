/**
 * T134 — `payments.confirm` bridge handler (Wave H GREEN).
 *
 * Confirms a `started` PaymentAttempt by handing control to the FSM,
 * which evaluates the settlement invariant inside one SQLite
 * transaction. On `ok` the same transaction holds the `payment.settled`
 * audit event with the full tender-line breakdown (AD-9 / R-8).
 *
 * Trust-boundary responsibilities (mirror of payments-start.ts §1–5):
 *
 *   1. Session gate AND attempt-binding gate via `requireOperatorSession`
 *      with the gating projection (tenant_isolation / wrong_owner /
 *      attempt_terminal collapse into the closed RefusalReason enum).
 *   2. Idempotency replay BEFORE the terminal-state guard so a retry of
 *      a previously-successful confirm returns the persisted settled_at,
 *      not `attempt_terminal`.
 *   3. FSM call → refusal pass-through (tender_underpaid / internal_error /
 *      attempt_terminal).
 *   4. Settle + audit `payment.settled` with all applied lines, atomically
 *      (RT-496, `settlement-commit.ts`): the settled row, its frozen
 *      selling display name and the audit commit together or not at all.
 *      `external_reference` redaction lives inside the emitter — the
 *      handler forwards raw row data.
 *   5. A same-key replay of a settled attempt re-emits a missing
 *      `payment.settled` audit when the row carries its own attribution
 *      (RT-496, `settled-audit-reconciler.ts`).
 *
 * SECURITY:
 *   • Replay outcome reconstructed from row state, never from outbox
 *     payload (the outbox is hashed only — R-10).
 *   • Audit emission is the only place `external_reference` would
 *     surface in a payload; the emitter redacts it to `'*****'`.
 *   • Operator attribution comes from the attempt row's
 *     `acting_operator_id`, which 005's handoff bridge stamped from
 *     the trusted main-side session (FR-013).
 */

import { attemptActionPayload } from '../action-payload.js';
import type { CashShiftGate } from '../cash-shift-gate.js';
import { requireOperatorSession } from '../require-operator-session.js';
import type { OperatorSessionForPayments } from '../require-operator-session.js';
import type { ConfirmOutcome } from '../fsm/payment-attempt-fsm.js';
import type { IdempotencyHelper } from '../idempotency.js';
import { heldCardLine } from '../held-card-line.js';
import { appliedTenderBreakdown, type SettlementCommitter } from '../settlement-commit.js';
import type { SettledAuditReconciler } from '../settled-audit-reconciler.js';
import type { VoucherRedeemAnswer, VoucherRedeemer } from '../voucher-redeemer.js';
import type {
  PaymentAttemptsRepository,
  PaymentAttemptRow,
} from '../repositories/payment-attempts.repository.js';
import type {
  PaymentTenderLineRow,
  PaymentTenderLinesRepository,
} from '../repositories/payment-tender-lines.repository.js';
import type {
  PaymentsConfirmRequest,
  PaymentsConfirmResponse,
} from '../../../shared/bridge-api.js';
import type { FailureReason, RefusalReason } from '../../../shared/payments/types.js';

export interface PaymentsConfirmHandlerDeps {
  getCurrentSession: () => OperatorSessionForPayments | null;
  attemptsRepo: Pick<PaymentAttemptsRepository, 'findById'>;
  linesRepo: Pick<PaymentTenderLinesRepository, 'findByAttempt'>;
  /**
   * RT-496 — settles the attempt and writes its `payment.settled` audit in
   * one transaction. Required: without it a settle could commit without the
   * audit that finalize and the cash-up hold depend on.
   */
  settlement: SettlementCommitter;
  /** RT-496 — re-emits a stranded settlement's audit on a same-key replay. */
  settledAuditReconciler: Pick<SettledAuditReconciler, 'healAttempt'>;
  idempotency: IdempotencyHelper;
  /**
   * RTV-102 — redeems the applied vouchers before the settle. Absent (vouchers are off): a voucher
   * line that still has to be redeemed refuses `dependency_unavailable`. The cashier's confirm
   * and manager recovery's need the same instance, or an ask in flight is not shared.
   */
  voucherRedeemer?: VoucherRedeemer | undefined;
  /** RTV-102 — starts the resolver: a voucher answered after a cancel is on its way back. */
  releaseVouchers?: (() => void) | undefined;
  clock: () => Date;
  /**
   * RT-998 — an attempt holding an applied cash line settles only while the
   * terminal has an open shift (`cash-shift-gate.ts`): a shift closed after the
   * apply must not let the cash settle outside every shift window. Absent means
   * no gate; production always wires it, and with the shift flag off it allows.
   */
  cashShiftGate?: CashShiftGate;
  /**
   * RT-309 D9 — true while the current session is locked for an authority
   * conflict (`lock_cause: 'authority_conflict'`). The voucher redeem sweep
   * awaits the network; a conflict lock (or «إنهاء هنا») that lands meanwhile
   * must not let the attempt settle. Absent: only a session change fences.
   */
  isAuthorityConflictLocked?: (() => boolean) | undefined;
}

export type PaymentsConfirmHandler = (
  req: PaymentsConfirmRequest,
) => Promise<PaymentsConfirmResponse>;

export function createPaymentsConfirmHandler(
  deps: PaymentsConfirmHandlerDeps,
): PaymentsConfirmHandler {
  const {
    getCurrentSession,
    attemptsRepo,
    linesRepo,
    idempotency,
    clock,
    settlement,
    settledAuditReconciler,
    cashShiftGate,
  } = deps;

  return async function paymentsConfirm(req): Promise<PaymentsConfirmResponse> {
    const session = getCurrentSession();
    if (session === null) {
      return await Promise.resolve({ kind: 'refused', reason: 'no_session' });
    }

    const row = attemptsRepo.findById(req.payment_attempt_id);
    if (row === undefined) {
      return await Promise.resolve({ kind: 'refused', reason: 'attempt_terminal' });
    }

    // Idempotency replay is checked BEFORE the terminal-state guard so a
    // retry of a successful confirm returns the persisted settled_at, not
    // `attempt_terminal`. We still need session-level isolation/ownership
    // checks to fire first — a cross-tenant probe of a guessed attempt id
    // must collapse to tenant_isolation, never leak existence through an
    // idempotency check. So: session/isolation gate first, then idempotency,
    // then FSM.
    const gateIsolation = requireOperatorSession({
      session,
      allowedRoles: ['cashier', 'manager', 'admin'],
      attempt: {
        operator_session_id: row.operator_session_id,
        tenant_id: row.tenant_id,
        branch_id: row.branch_id,
        terminal_id: row.terminal_id,
        // Force the non-terminal-state guard to pass for the isolation pass —
        // the real terminal-state decision belongs to the idempotency replay
        // path below + the FSM.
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
      action_kind: 'payment.confirm',
      payload: attemptActionPayload(req),
      acting_operator_id: row.acting_operator_id,
      created_at: clock().toISOString(),
    });

    if (reservation.kind === 'mismatch') {
      return await Promise.resolve({ kind: 'refused', reason: 'idempotency_payload_mismatch' });
    }

    if (reservation.kind === 'replay') {
      // Reconstruct from row state. The settled_at column is the source of
      // truth — `state='settled'` AND `settled_at IS NOT NULL` always
      // co-occur (data-model §"PaymentAttempt" Invariant 2).
      if (row.state === 'settled' && row.settled_at !== null) {
        // RT-496: a settle from before the atomic fix may have lost its
        // audit. Heal it here when the row carries its own attribution; an
        // unattributable strand stays held for manual review.
        settledAuditReconciler.healAttempt(row.payment_attempt_id);
        return await Promise.resolve({ kind: 'ok', settled_at: row.settled_at });
      }
      // Outbox row exists but row state is not settled — impossible under
      // atomic-transaction guarantees (R-10). Refuse generically.
      return await Promise.resolve({ kind: 'refused', reason: 'internal_error' });
    }

    // Now apply the terminal-state guard. attempt_terminal here is the only
    // legitimate refusal that can fire after the isolation+idempotency
    // checks — replay would have returned above; the row is non-`started`
    // for some other reason (cancelled / failed / force_failed).
    if (row.state !== 'started') {
      return await Promise.resolve({ kind: 'refused', reason: 'attempt_terminal' });
    }

    // RTV-116 — a card may be charged with nothing recorded: before the sweep, so no voucher is
    // redeemed for a sale that cannot settle yet. The FSM refuses it too.
    if (heldCardLine(linesRepo.findByAttempt(req.payment_attempt_id)) !== undefined) {
      return { kind: 'refused', reason: 'card_charge_unresolved' };
    }

    // RT-998 — before the voucher redeem sweep, so a refused settle has touched
    // nothing: the attempt stays `started` and a retry settles once a shift is open.
    if (
      holdsAppliedCash(linesRepo, req.payment_attempt_id) &&
      cashShiftGate?.(row) === 'shift_required'
    ) {
      return { kind: 'refused', reason: 'shift_not_open' };
    }

    return await sweepAndSettle({
      deps: {
        attemptsRepo,
        linesRepo,
        clock,
        settlement,
        getCurrentSession,
        isAuthorityConflictLocked: deps.isAuthorityConflictLocked,
        voucherRedeemer: deps.voucherRedeemer,
        releaseVouchers: deps.releaseVouchers,
      },
      row,
      session,
      req,
    });
  };
}

/** The attempt holds a cash line that is applied (and so would settle as cash). */
function holdsAppliedCash(
  linesRepo: Pick<PaymentTenderLinesRepository, 'findByAttempt'>,
  paymentAttemptId: string,
): boolean {
  return linesRepo
    .findByAttempt(paymentAttemptId)
    .some((l) => l.tender_type === 'cash' && l.state === 'applied');
}

interface SettleContext {
  deps: Pick<
    PaymentsConfirmHandlerDeps,
    | 'attemptsRepo'
    | 'linesRepo'
    | 'clock'
    | 'settlement'
    | 'getCurrentSession'
    | 'isAuthorityConflictLocked'
    | 'voucherRedeemer'
    | 'releaseVouchers'
  >;
  row: PaymentAttemptRow;
  session: OperatorSessionForPayments;
  req: PaymentsConfirmRequest;
}

/**
 * RTV-102 (design 33 §3.2) — redeems the applied vouchers, then settles.
 *
 * A voucher never ends the payment: whatever goes wrong, the attempt stays `started` with its cash,
 * its card and its used vouchers on it, and the cashier confirms again or cancels. HTTP cannot live
 * inside `db.transaction()`, so the vouchers are redeemed first and the atomic settle (RT-496) then
 * reads the lines again; the FSM refuses one that is not redeemed.
 */
async function sweepAndSettle(ctx: SettleContext): Promise<PaymentsConfirmResponse> {
  const { deps, row, session, req } = ctx;
  const due = vouchersToRedeem(ctx);
  // Nothing is awaited without a voucher, so a cancel sent after this confirm cannot overtake it.
  const refused = due.length === 0 ? null : await redeemVouchers(ctx, due);
  if (refused !== null) {
    // A cancel that landed while an answer was on its way left that voucher to the resolver.
    deps.releaseVouchers?.();
    return { kind: 'refused', reason: refused };
  }
  const outcome = settleWithAudit({ ...deps, row, session, req });
  if (outcome.kind === 'refused') return { kind: 'refused', reason: outcome.reason };
  return { kind: 'ok', settled_at: outcome.settled_at };
}

/** The applied vouchers that are not redeemed yet, in order. */
function vouchersToRedeem({ deps, row }: SettleContext): PaymentTenderLineRow[] {
  return deps.linesRepo
    .findByAttempt(row.payment_attempt_id)
    .filter(
      (l) =>
        l.tender_type === 'internal_voucher' &&
        l.state === 'applied' &&
        l.voucher_authority_redemption_id === null,
    );
}

/** Redeems the vouchers one by one; why the settle must stop, or null. */
async function redeemVouchers(
  ctx: SettleContext,
  due: readonly PaymentTenderLineRow[],
): Promise<RefusalReason | null> {
  const { deps, row, session } = ctx;
  const { voucherRedeemer } = deps;
  if (voucherRedeemer === undefined) return 'dependency_unavailable';
  // RT-1110: the redeem claim is the admitted cashier's users.id, as for the sale.
  const cashierUserId = sellingUserIdOf(session, row.acting_operator_id);
  for (const line of due) {
    const answer = await voucherRedeemer.redeem(line.tender_line_id, cashierUserId);
    // RT-309 D9: the ask awaited the network. A session that lost its authority meanwhile
    // (conflict-locked, ended, replaced) never settles, and asks for no further voucher.
    if (authorityLostDuring(ctx)) return 'no_session';
    if (deps.attemptsRepo.findById(row.payment_attempt_id)?.state !== 'started') {
      return 'attempt_terminal';
    }
    if (answer.kind !== 'redeemed') return refusalOf(answer);
  }
  return null;
}

/** RT-309 D9 — the confirming session is gone, replaced, or now conflict-locked. */
function authorityLostDuring(ctx: SettleContext): boolean {
  const now = ctx.deps.getCurrentSession();
  if (now?.operator_session_id !== ctx.session.operator_session_id) return true;
  return ctx.deps.isAuthorityConflictLocked?.() === true;
}

/**
 * RT-496 — settle the attempt with its `payment.settled` audit (AD-9 / R-8),
 * atomically. The applied lines are read BEFORE the transaction: confirm
 * changes only the attempt row and the outbox, so they are already final
 * (the voucher sweep has stamped its redemption ids). Only `applied` lines
 * participate in the breakdown.
 */
function settleWithAudit(input: {
  settlement: SettlementCommitter;
  linesRepo: Pick<PaymentTenderLinesRepository, 'findByAttempt'>;
  row: PaymentAttemptRow;
  session: OperatorSessionForPayments;
  req: PaymentsConfirmRequest;
  clock: () => Date;
}): ConfirmOutcome {
  const { row, session, req } = input;
  const settled_at = input.clock().toISOString();
  // RT-224 step 2: the sale's own cashier `users.id`, captured now — the only
  // time it is known — for the device-path sale sync. Only for an admitted
  // cashier session that is the attempt's acting operator; never guessed.
  const selling_user_id = sellingUserIdOf(session, row.acting_operator_id);
  return input.settlement.commit(
    { payment_attempt_id: req.payment_attempt_id, settled_at, action_id: req.idempotency_key },
    {
      payment_attempt_id: req.payment_attempt_id,
      cart_id: row.envelope_cart_id,
      handoff_action_id: row.envelope_handoff_action_id,
      settled_at,
      attribution_operator_id: row.acting_operator_id,
      selling_operator_display_name: session.display_name,
      ...(selling_user_id === null ? {} : { selling_user_id }),
      tenant_id: row.tenant_id,
      branch_id: row.branch_id,
      originating_terminal_id: row.terminal_id,
      session_id: session.operator_session_id,
      tender_lines: appliedTenderBreakdown(
        input.linesRepo.findByAttempt(req.payment_attempt_id),
        settled_at,
      ),
    },
  );
}

/**
 * RT-224 step 2: the confirming session's `users.id` when it is an admitted
 * cashier session AND the operator who started the attempt; else null.
 */
export function sellingUserIdOf(
  session: OperatorSessionForPayments,
  actingOperatorId: string,
): string | null {
  const userId = session.user_id;
  if (userId === undefined || userId.length === 0) return null;
  return session.operator_id === actingOperatorId ? userId : null;
}

// Re-export the row type for downstream handlers that depend on the same
// projection (e.g., payments-cancel uses the same gating shape).
export type { PaymentAttemptRow };

/**
 * RT-1331: the V-A refusals of a redeem that name a voucher fact the cashier is told
 * (`voucher-refusal-copy.ts`; owner decision 2026-11-19, superseding F-A4B-003's single generic
 * line). Every other refusal (`validation_failure`, `intent_token_*`, ...) and an unanswered ask are
 * `dependency_unavailable`.
 */
const NAMED_REDEEM_REFUSALS = [
  'voucher_not_found',
  'voucher_expired',
  'voucher_cancelled',
  'voucher_already_redeemed',
  'voucher_tenant_mismatch',
  'voucher_branch_mismatch',
] as const satisfies readonly FailureReason[];

type NamedRedeemRefusal = (typeof NAMED_REDEEM_REFUSALS)[number];

function isNamedRedeemRefusal(reason: string): reason is NamedRedeemRefusal {
  return (NAMED_REDEEM_REFUSALS as readonly string[]).includes(reason);
}

/** The bridge refusal for a voucher that was not redeemed. */
function refusalOf(answer: Exclude<VoucherRedeemAnswer, { kind: 'redeemed' }>): RefusalReason {
  if (answer.kind === 'no_cashier') return 'role_denied';
  return answer.kind === 'never_used' && isNamedRedeemRefusal(answer.reason)
    ? answer.reason
    : 'dependency_unavailable';
}
