/**
 * 006 Wave 4 — shared helper for voucher V-A `validate` + line persistence.
 *
 * Drives the V-A `validateVoucher` client + the TenderLine FSM. Used by
 * both `vouchers.validate` (T260; standalone bridge entry) and
 * `tender.apply` (T263; voucher branch of the unified tender entry).
 * Both call sites produce identical observable state because they share
 * this helper.
 *
 * Sequence:
 *   1. The caller has already gated session/role/isolation/idempotency
 *      via `requireOperatorSession` + `idempotency.checkOrReserve`.
 *   2. This helper calls `validateVoucher` (HTTP — must happen outside
 *      any SQLite transaction).
 *   3. The V-A outcome (validated / refused / authority_unreachable) is
 *      mapped to a TenderLineFsm `apply` call:
 *        • `validated` → fsm.apply with `voucher_outcome.kind='validated'`
 *        • `refused`   → fsm.apply with `voucher_outcome.kind='refused'`
 *          (the FSM persists a refused-state row + outbox row in one txn)
 *        • `authority_unreachable` → no FSM call; refusal envelope
 *          `dependency_unavailable` is returned. No persisted line.
 *   4. Audit emission on FSM outcome (tender.applied or tender.refused).
 *
 * FR-017: the bridge response never carries
 * `voucher_redemption_intent_token` — that field is persisted main-side
 * via the FSM's `voucher_outcome` thread and never crosses to the
 * renderer (the response is the closed minimised shape).
 *
 * F-A4B-001: closed-set refusal mapping is the V-A client's
 * responsibility (`mapRefusalCode` in `refusal-mapping.ts`); this
 * helper does NOT introduce a parallel mapping path.
 *
 * F-A4B-002: this module imports nothing from admin `Voucher*` schemas —
 * only the V-A client types + the bridge-api `TenderApplyResponse`.
 */

import type { OperatorSessionForPayments } from '../require-operator-session.js';
import type { TenderLineFsm } from '../fsm/tender-line-fsm.js';
import type { PaymentAuditEmitter } from '../audit-emitter.js';
import { heldCardLine } from '../held-card-line.js';
import { isSetAside, type PaymentAttemptRow } from '../repositories/payment-attempts.repository.js';
import type { PaymentTenderLineRow } from '../repositories/payment-tender-lines.repository.js';
import type {
  ValidateVoucherInput,
  ValidateVoucherOutcome,
} from '../voucher-authority-client/validate.js';

import { sellingUserIdOf } from './payments-confirm.js';

export interface ApplyVoucherLineDeps {
  validateVoucher: (input: ValidateVoucherInput) => Promise<ValidateVoucherOutcome>;
  tenderLineFsm: Pick<TenderLineFsm, 'apply'>;
  auditEmitter: Pick<PaymentAuditEmitter, 'emitTenderApplied' | 'emitTenderRefused'>;
}

export interface ApplyVoucherLineInput {
  session: OperatorSessionForPayments;
  attempt: PaymentAttemptRow;
  tender_line_id: string;
  voucher_code: string;
  amount_applied_minor: number;
  remaining_balance_minor: number;
  /**
   * RT-1331 (decision 1A): the forfeit the cashier confirmed, if any. A forfeit above
   * zero is applied only when this equals what V-A reports on this very validate.
   */
  forfeit_ack_minor?: number;
  /**
   * RT-1110 (device-only credential): the admitted cashier's `users.id`, sent to
   * V-A as `operatorUserId` (`sellingUserIdOf`). Null when the session has no
   * cashier admission (a manager / admin session): then V-A is not called.
   */
  operator_user_id: string | null;
  applied_at: string;
  action_id: string;
}

export type ApplyVoucherLineOutcome =
  | {
      kind: 'ok';
      tender_line_id: string;
      applied_at: string;
      /** Authority-confirmed amount; equals input when V-A validates without capping. */
      applied_amount_minor: number;
    }
  | {
      /**
       * RT-1331: the voucher is worth more than the amount applied and the cashier has
       * not confirmed the forfeit. Nothing was persisted or audited. The amount is for
       * the renderer's prompt only: never log it, audit it or hand it to the FSM.
       */
      kind: 'forfeit_confirmation_required';
      forfeited_amount_minor: number;
    }
  | {
      kind: 'refused';
      reason:
        | 'voucher_not_found'
        | 'voucher_expired'
        | 'voucher_cancelled'
        | 'voucher_already_redeemed'
        | 'voucher_tenant_mismatch'
        | 'voucher_branch_mismatch'
        | 'non_cash_overpayment_refused'
        | 'dependency_unavailable'
        // RTV-116: a card may be charged with nothing recorded for this sale.
        | 'card_charge_unresolved'
        // RT-1110: a session with no cashier admission cannot apply a voucher.
        | 'role_denied'
        | 'internal_error';
    };

/** What a handler knows about the voucher tender request it is serving. */
export interface VoucherTenderRequest {
  payment_attempt_id: string;
  voucher_code: string;
  amount_applied_minor: number;
  /** RT-1331: the confirmed forfeit (see `ApplyVoucherLineInput.forfeit_ack_minor`). */
  voucher_forfeit_ack_minor?: number | undefined;
  idempotency_key: string;
}

/**
 * Remaining balance computed main-side (R-7): the envelope subtotal less the net
 * (amount minus change) of every line already applied. Cap enforcement is V-A's
 * job — POS sends its local view so V-A can refuse `non_cash_overpayment_refused`
 * when the input exceeds either the voucher balance or what the attempt still owes.
 */
function remainingBalanceMinor(
  attempt: PaymentAttemptRow,
  existing: readonly PaymentTenderLineRow[],
): number {
  let appliedNetSum = 0;
  for (const line of existing) {
    if (line.state !== 'applied') continue;
    appliedNetSum += line.amount_applied_minor - (line.change_due_minor ?? 0);
  }
  return attempt.envelope_subtotal_minor - appliedNetSum;
}

/**
 * `applyVoucherLine` for a request already gated by its handler: computes the
 * remaining balance from the attempt's existing lines, then runs the V-A flow.
 */
export function applyVoucherForRequest(
  req: VoucherTenderRequest,
  ctx: {
    session: OperatorSessionForPayments;
    attempt: PaymentAttemptRow;
    tender_line_id: string;
    now: string;
    existingLines: readonly PaymentTenderLineRow[];
  },
  deps: ApplyVoucherLineDeps,
): Promise<ApplyVoucherLineOutcome> {
  // RTV-116: before V-A is asked, so a refused voucher has touched nothing. The FSM refuses it too.
  if (isSetAside(ctx.attempt) || heldCardLine(ctx.existingLines) !== undefined) {
    return Promise.resolve({ kind: 'refused', reason: 'card_charge_unresolved' });
  }
  return applyVoucherLine(
    {
      session: ctx.session,
      attempt: ctx.attempt,
      tender_line_id: ctx.tender_line_id,
      voucher_code: req.voucher_code,
      amount_applied_minor: req.amount_applied_minor,
      remaining_balance_minor: remainingBalanceMinor(ctx.attempt, ctx.existingLines),
      ...(req.voucher_forfeit_ack_minor !== undefined
        ? { forfeit_ack_minor: req.voucher_forfeit_ack_minor }
        : {}),
      // The same source as the sale's `selling_user_id` (payments-confirm).
      operator_user_id: sellingUserIdOf(ctx.session, ctx.attempt.acting_operator_id),
      applied_at: ctx.now,
      action_id: req.idempotency_key,
    },
    deps,
  );
}

type RefusalReason = Parameters<
  ApplyVoucherLineDeps['auditEmitter']['emitTenderRefused']
>[0]['refusal_reason'];

/** `tender.refused` for this line: one shape for both refusal branches of the flow. */
function emitRefused(
  input: ApplyVoucherLineInput,
  deps: ApplyVoucherLineDeps,
  reason: RefusalReason,
): void {
  deps.auditEmitter.emitTenderRefused({
    tender_line_id: input.tender_line_id,
    payment_attempt_id: input.attempt.payment_attempt_id,
    tender_type: 'internal_voucher',
    refusal_reason: reason,
    refused_at: input.applied_at,
    attribution_operator_id: input.session.operator_id,
    tenant_id: input.attempt.tenant_id,
    branch_id: input.attempt.branch_id,
    originating_terminal_id: input.attempt.terminal_id,
    session_id: input.session.operator_session_id,
  });
}

/**
 * V-A refused the voucher: the FSM persists a `refused`-state row (mirrors the
 * external_card_terminal overpayment refusal behaviour) and the refusal is audited.
 * The handler trusts the V-A refusal verbatim; the FSM call's purpose is row
 * persistence + outbox.
 */
function persistAuthorityRefusal(
  input: ApplyVoucherLineInput,
  deps: ApplyVoucherLineDeps,
  mapped: ReturnType<typeof mapClosedRefusal>,
): ApplyVoucherLineOutcome {
  deps.tenderLineFsm.apply({
    tender_line_id: input.tender_line_id,
    payment_attempt_id: input.attempt.payment_attempt_id,
    tender_type: 'internal_voucher',
    amount_applied_minor: input.amount_applied_minor,
    voucher_code: input.voucher_code,
    voucher_outcome: { kind: 'refused', reason: mapped },
    attribution_operator_id: input.session.operator_id,
    applied_at: input.applied_at,
    action_id: input.action_id,
  });
  emitRefused(input, deps, mapped);
  return { kind: 'refused', reason: mapped };
}

/**
 * RT-1331 (decision 1A): a redemption consumes the whole voucher, so the part of its
 * value above the applied amount is forfeited. Null when nothing is forfeited or the
 * cashier already confirmed exactly that amount; otherwise the answer that asks for it.
 * The confirmed call validates again (a fresh intent), so a changed voucher value asks
 * again instead of applying a stale confirmation. Nothing is persisted or audited.
 */
function forfeitConfirmation(
  forfeitedMinor: number,
  input: ApplyVoucherLineInput,
): ApplyVoucherLineOutcome | null {
  if (forfeitedMinor > 0 && input.forfeit_ack_minor !== forfeitedMinor) {
    return { kind: 'forfeit_confirmation_required', forfeited_amount_minor: forfeitedMinor };
  }
  return null;
}

/**
 * Run the V-A validate + persist-line flow. The caller owns
 * session/role/isolation/idempotency gating; this helper only handles
 * the V-A call + FSM apply + audit emission.
 */
export async function applyVoucherLine(
  input: ApplyVoucherLineInput,
  deps: ApplyVoucherLineDeps,
): Promise<ApplyVoucherLineOutcome> {
  // RT-1110: V-A accepts only a cashier claim backed by an active admission of this
  // device. A session without one would be refused 403, so do not call; nothing is
  // persisted or audited (like `dependency_unavailable`), and the cashier is told the
  // session's role cannot do this.
  if (input.operator_user_id === null) {
    return { kind: 'refused', reason: 'role_denied' };
  }
  const outcome = await deps.validateVoucher({
    code: input.voucher_code,
    payment_attempt_id: input.attempt.payment_attempt_id,
    applied_amount_minor: input.amount_applied_minor,
    remaining_balance_minor: input.remaining_balance_minor,
    operatorUserId: input.operator_user_id,
  });

  if (outcome.kind === 'authority_unreachable') {
    // No FSM call, no persisted line — the cashier can retry. Same
    // posture as `tender.apply` for any unrecoverable pre-FSM refusal.
    return { kind: 'refused', reason: 'dependency_unavailable' };
  }

  if (outcome.kind === 'refused') {
    return persistAuthorityRefusal(input, deps, mapClosedRefusal(outcome.reason));
  }

  const confirmation = forfeitConfirmation(outcome.forfeited_amount_minor, input);
  if (confirmation !== null) {
    return confirmation;
  }

  // V-A validated. Thread the validated outcome into the FSM; the line
  // is persisted with `voucher_redemption_intent_token` set main-side.
  const fsmOutcome = deps.tenderLineFsm.apply({
    tender_line_id: input.tender_line_id,
    payment_attempt_id: input.attempt.payment_attempt_id,
    tender_type: 'internal_voucher',
    // The REQUESTED amount, as on the refused branch above: the FSM persists
    // the authority's `voucher_outcome.applied_amount_minor` on the line, but
    // hashes this field into the outbox row, and a same-key retry can only
    // reproduce the request (RT-304).
    amount_applied_minor: input.amount_applied_minor,
    voucher_code: input.voucher_code,
    voucher_outcome: {
      kind: 'validated',
      redemption_intent_token: outcome.redemption_intent_token,
      applied_amount_minor: outcome.applied_amount_minor,
    },
    attribution_operator_id: input.session.operator_id,
    applied_at: input.applied_at,
    action_id: input.action_id,
  });

  if (fsmOutcome.kind === 'refused') {
    // FSM authority-side overpayment refusal (the FSM compared
    // `outcome.applied_amount_minor` against the local remaining balance
    // and refused). Persist + audit accordingly.
    emitRefused(input, deps, fsmOutcome.reason);
    return {
      kind: 'refused',
      reason: 'non_cash_overpayment_refused',
    };
  }

  deps.auditEmitter.emitTenderApplied({
    tender_line_id: fsmOutcome.tender_line_id,
    payment_attempt_id: input.attempt.payment_attempt_id,
    tender_type: 'internal_voucher',
    amount_applied_minor: outcome.applied_amount_minor,
    applied_at: fsmOutcome.applied_at,
    attribution_operator_id: input.session.operator_id,
    tenant_id: input.attempt.tenant_id,
    branch_id: input.attempt.branch_id,
    originating_terminal_id: input.attempt.terminal_id,
    session_id: input.session.operator_session_id,
  });

  return {
    kind: 'ok',
    tender_line_id: fsmOutcome.tender_line_id,
    applied_at: fsmOutcome.applied_at,
    applied_amount_minor: outcome.applied_amount_minor,
  };
}

/**
 * Map the V-A client's `VoucherRefusalReason` (broad closed set from
 * `refusal-mapping.ts`) to the narrower bridge-facing refusal subset
 * advertised by `tender.apply` / `vouchers.validate` responses
 * (contracts/bridge-api.md §"tender.apply" voucher branch).
 *
 * F-A4B-001 — every code in the V-A client's literal-union is already
 * validated against the closed set. Codes that are not in the
 * bridge-facing subset (e.g., `store_context_required`,
 * `idempotency_key_required`, intent-token states) collapse to
 * `validation_failure`-equivalent semantics; we surface them as
 * `non_cash_overpayment_refused` only when the V-A client returns it
 * verbatim, otherwise as generic `voucher_not_found` — but every value
 * here is exhaustively typed so a future widening fails compile.
 */
function mapClosedRefusal(
  code:
    | 'voucher_not_found'
    | 'voucher_expired'
    | 'voucher_cancelled'
    | 'voucher_already_redeemed'
    | 'voucher_tenant_mismatch'
    | 'voucher_branch_mismatch'
    | 'non_cash_overpayment_refused'
    | 'validation_failure'
    | 'store_context_required'
    | 'idempotency_key_required'
    | 'idempotency_key_malformed'
    | 'idempotency_key_conflict'
    | 'intent_token_not_found'
    | 'intent_token_expired'
    | 'intent_token_payment_attempt_mismatch'
    | 'redemption_not_found'
    | 'redemption_tenant_mismatch'
    | 'redemption_branch_mismatch'
    | 'redemption_consumed_by_sale',
):
  | 'voucher_not_found'
  | 'voucher_expired'
  | 'voucher_cancelled'
  | 'voucher_already_redeemed'
  | 'voucher_tenant_mismatch'
  | 'voucher_branch_mismatch'
  | 'non_cash_overpayment_refused' {
  switch (code) {
    case 'voucher_not_found':
    case 'voucher_expired':
    case 'voucher_cancelled':
    case 'voucher_already_redeemed':
    case 'voucher_tenant_mismatch':
    case 'voucher_branch_mismatch':
    case 'non_cash_overpayment_refused':
      return code;
    // Validation-failure / idempotency / intent-token / redemption codes
    // are out-of-band for the cashier-facing surface — the cashier sees
    // the "unknown code" line. Map to voucher_not_found (closed enum on
    // the bridge response; F-A4B-001's closed set, and RT-1331's
    // `voucher-refusal-copy.ts`, which supersedes F-A4B-003's single
    // generic line). The structured V-A code continues to flow into
    // Sentry/audit via the V-A client's logger.
    default:
      return 'voucher_not_found';
  }
}
