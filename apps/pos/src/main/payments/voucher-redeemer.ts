/**
 * RTV-102 (design 33 §3.2) — the only code that asks the voucher authority to redeem.
 *
 * `payments.confirm` and the deferred-reversal resolver both use it, so a voucher is asked for in one
 * way: one key per line for ever, the same body, one ask in flight per line. The line is marked before
 * the request leaves, so a lost answer or a restart still knows that the voucher may have been used.
 *
 * Not built in production while vouchers are off. Whoever wires it gives the SAME instance to confirm
 * and to the resolver; the ask in flight is only shared within one instance.
 */
import type { PaymentAuditEmitter } from './audit-emitter.js';
import type { TenderLineFsm } from './fsm/tender-line-fsm.js';
import type { PaymentAttemptsRepository } from './repositories/payment-attempts.repository.js';
import type {
  PaymentTenderLineRow,
  PaymentTenderLinesRepository,
} from './repositories/payment-tender-lines.repository.js';
import type {
  RedeemVoucherInput,
  RedeemVoucherOutcome,
} from './voucher-authority-client/redeem.js';
import type { VoucherRefusalReason } from './voucher-authority-client/refusal-mapping.js';

export interface VoucherRedeemerDeps {
  attemptsRepo: Pick<PaymentAttemptsRepository, 'findById'>;
  linesRepo: Pick<
    PaymentTenderLinesRepository,
    'findByLineId' | 'markVoucherRedeemSent' | 'persistAuthorityRedemptionId'
  >;
  tenderLineFsm: Pick<TenderLineFsm, 'confirmReversed'>;
  auditEmitter: Pick<PaymentAuditEmitter, 'emitTenderReversed'>;
  redeemVoucher: (
    input: RedeemVoucherInput,
    options: { idempotencyKey: string },
  ) => Promise<RedeemVoucherOutcome>;
  clock: () => Date;
}

export type VoucherRedeemAnswer =
  /** The voucher is used, and the line holds its redemption id. */
  | { kind: 'redeemed'; redemption_id: string }
  /** The voucher was not used and this line can never use it: the line is `reversed`. */
  | { kind: 'never_used'; reason: VoucherRefusalReason }
  /** A line never sent needs an admitted cashier. Nothing was sent. */
  | { kind: 'no_cashier' }
  /** No answer, or one that proves nothing. The line is as it was. */
  | { kind: 'unknown' };

export interface VoucherRedeemer {
  /** `cashierUserId`: the admitted cashier's `users.id`; only a line never sent before needs it. */
  redeem(tender_line_id: string, cashierUserId: string | null): Promise<VoucherRedeemAnswer>;
}

/**
 * What proves, on a REPEATED ask, that the earlier one used nothing. A used token is answered
 * `intent_token_not_found` before any of these is looked at (`vouchers-pos.service.ts`). Every other
 * refusal of a repeated ask may hide a voucher that was used.
 */
const NEVER_USED: ReadonlySet<VoucherRefusalReason> = new Set<VoucherRefusalReason>([
  'intent_token_expired',
  'voucher_already_redeemed',
  'voucher_cancelled',
  'voucher_expired',
  'voucher_branch_mismatch',
]);

const UNKNOWN = { kind: 'unknown' } as const;

export function createVoucherRedeemer(deps: VoucherRedeemerDeps): VoucherRedeemer {
  const { attemptsRepo, linesRepo, tenderLineFsm, auditEmitter, redeemVoucher, clock } = deps;
  const inFlight = new Map<string, Promise<VoucherRedeemAnswer>>();

  /** The voucher was not used: the line stops counting, and the audit says so. */
  function takeOff(line: PaymentTenderLineRow, reason: VoucherRefusalReason): VoucherRedeemAnswer {
    const attempt = attemptsRepo.findById(line.payment_attempt_id);
    if (attempt === undefined) return UNKNOWN;
    const reversed = tenderLineFsm.confirmReversed({
      tender_line_id: line.tender_line_id,
      payment_attempt_id: line.payment_attempt_id,
      reversed_at: clock().toISOString(),
      attribution_operator_id: line.attribution_operator_id,
      action_id: `${line.tender_line_id}:redeem-refused`,
    });
    if (reversed.kind === 'refused') return UNKNOWN;
    auditEmitter.emitTenderReversed({
      tender_line_id: line.tender_line_id,
      payment_attempt_id: line.payment_attempt_id,
      tender_type: 'internal_voucher',
      reversed_at: reversed.reversed_at,
      attribution_operator_id: line.attribution_operator_id,
      tenant_id: attempt.tenant_id,
      branch_id: attempt.branch_id,
      originating_terminal_id: attempt.terminal_id,
      session_id: attempt.operator_session_id,
      manual_void_required: false,
      ...(line.reversal_pending_since === null
        ? {}
        : { reversal_pending_since: line.reversal_pending_since }),
    });
    return { kind: 'never_used', reason };
  }

  /** Applies the answer to the line as it is NOW; a cancel may have moved it while we waited. */
  function applyAnswer(
    tender_line_id: string,
    outcome: RedeemVoucherOutcome,
    firstAsk: boolean,
  ): VoucherRedeemAnswer {
    if (outcome.kind === 'redeemed') {
      linesRepo.persistAuthorityRedemptionId({
        tender_line_id,
        voucher_authority_redemption_id: outcome.redemption_id,
      });
      return { kind: 'redeemed', redemption_id: outcome.redemption_id };
    }
    if (outcome.kind !== 'refused') return UNKNOWN;
    if (!firstAsk && !NEVER_USED.has(outcome.reason)) return UNKNOWN;
    const line = linesRepo.findByLineId(tender_line_id);
    if (line === undefined || line.voucher_authority_redemption_id !== null) return UNKNOWN;
    return takeOff(line, outcome.reason);
  }

  /** A line never sent may go only while it is part of an open payment. */
  function mayStart(line: PaymentTenderLineRow): boolean {
    return (
      line.state === 'applied' &&
      attemptsRepo.findById(line.payment_attempt_id)?.state === 'started'
    );
  }

  async function ask(
    line: PaymentTenderLineRow,
    cashierUserId: string | null,
  ): Promise<VoucherRedeemAnswer> {
    const { tender_line_id, voucher_redemption_intent_token: token } = line;
    const sentBefore = line.voucher_redeem_operator_user_id ?? null;
    if (sentBefore === null && !mayStart(line)) return UNKNOWN;
    if (token === null) return UNKNOWN;
    const operatorUserId = sentBefore ?? cashierUserId;
    if (operatorUserId === null) return { kind: 'no_cashier' };
    if (sentBefore === null) {
      linesRepo.markVoucherRedeemSent({ tender_line_id, operator_user_id: operatorUserId });
    }
    const outcome = await redeemVoucher(
      {
        payment_attempt_id: line.payment_attempt_id,
        redemption_intent_token: token,
        operatorUserId,
      },
      { idempotencyKey: `${tender_line_id}:redeem` },
    ).catch((): RedeemVoucherOutcome => ({ kind: 'authority_unreachable' }));
    return applyAnswer(tender_line_id, outcome, sentBefore === null);
  }

  return {
    async redeem(tender_line_id, cashierUserId): Promise<VoucherRedeemAnswer> {
      const running = inFlight.get(tender_line_id);
      if (running !== undefined) return await running;
      const line = linesRepo.findByLineId(tender_line_id);
      if (line?.tender_type !== 'internal_voucher') return UNKNOWN;
      if (line.voucher_authority_redemption_id !== null) {
        return { kind: 'redeemed', redemption_id: line.voucher_authority_redemption_id };
      }
      if (line.state !== 'applied' && line.state !== 'reversal_pending') return UNKNOWN;
      const asked = ask(line, cashierUserId).finally(() => inFlight.delete(tender_line_id));
      inFlight.set(tender_line_id, asked);
      return await asked;
    },
  };
}
