/**
 * RTV-102 — what the voucher redeemer refuses to send or to conclude. The paths a payment really takes
 * are tested on a real database in `tests/integration/payments/voucher-payment-safe.test.ts`.
 */
import { describe, expect, it, vi } from 'vitest';

import type { PaymentTenderLineRow } from '../../../../src/main/payments/repositories/payment-tender-lines.repository.js';
import type { RedeemVoucherOutcome } from '../../../../src/main/payments/voucher-authority-client/redeem.js';
import {
  createVoucherRedeemer,
  type VoucherRedeemerDeps,
} from '../../../../src/main/payments/voucher-redeemer.js';
import {
  makeAttemptRow,
  makeAttemptsRepoDouble,
  makeAuditEmitterDouble,
  makeLineRow,
  makeTenderLineFsmDouble,
} from './__fixtures__/bridge-handler-deps.js';

const CASHIER = '44444444-4444-4444-8444-444444444444';

function setup(
  line: Partial<PaymentTenderLineRow> | null,
  outcome: RedeemVoucherOutcome = { kind: 'refused', reason: 'voucher_expired' },
  attempts = [makeAttemptRow()],
) {
  const row =
    line === null
      ? undefined
      : makeLineRow({
          tender_line_id: 'v1',
          tender_type: 'internal_voucher',
          voucher_redemption_intent_token: 'intent',
          ...line,
        });
  const redeemVoucher = vi.fn<VoucherRedeemerDeps['redeemVoucher']>(() => Promise.resolve(outcome));
  const linesRepo = {
    findByLineId: vi.fn(() => row),
    markVoucherRedeemSent: vi.fn(),
    persistAuthorityRedemptionId: vi.fn(),
  };
  const tenderLineFsm = makeTenderLineFsmDouble();
  const auditEmitter = makeAuditEmitterDouble();
  const redeemer = createVoucherRedeemer({
    attemptsRepo: makeAttemptsRepoDouble(attempts),
    linesRepo,
    tenderLineFsm,
    auditEmitter,
    redeemVoucher,
    clock: () => new Date('2026-12-24T10:00:00.000Z'),
  });
  return { redeemer, redeemVoucher, linesRepo, tenderLineFsm, auditEmitter };
}

describe('voucher redeemer — nothing is sent', () => {
  it.each<[string, Partial<PaymentTenderLineRow> | null]>([
    ['a line that does not exist', null],
    ['a line that is not a voucher', { tender_type: 'cash' }],
    ['a voucher already taken off', { state: 'reversed' }],
    ['a voucher never sent, once the payment let it go', { state: 'reversal_pending' }],
    [
      'a voucher sent and now on its way back: its token may be released (RTV-141)',
      { state: 'reversal_pending', voucher_redeem_operator_user_id: CASHIER },
    ],
    ['a voucher with no intent token', { voucher_redemption_intent_token: null }],
  ])('for %s', async (_name, line) => {
    const h = setup(line);
    expect(await h.redeemer.redeem('v1', CASHIER)).toEqual({ kind: 'unknown' });
    expect(h.redeemVoucher).not.toHaveBeenCalled();
    expect(h.linesRepo.markVoucherRedeemSent).not.toHaveBeenCalled();
  });

  it('with no cashier, and the line is not marked as asked for', async () => {
    const h = setup({});
    expect(await h.redeemer.redeem('v1', null)).toEqual({ kind: 'no_cashier' });
    expect(h.redeemVoucher).not.toHaveBeenCalled();
    expect(h.linesRepo.markVoucherRedeemSent).not.toHaveBeenCalled();
  });
});

describe('voucher redeemer — a refusal it cannot record is not "never used"', () => {
  it('when the line may not be closed', async () => {
    const h = setup({});
    h.tenderLineFsm.confirmReversed.mockReturnValueOnce({
      kind: 'refused',
      reason: 'line_not_applied',
    });
    expect(await h.redeemer.redeem('v1', CASHIER)).toEqual({ kind: 'unknown' });
    expect(h.auditEmitter.captured).toEqual([]);
  });

  it('when its payment is missing', async () => {
    const h = setup({ voucher_redeem_operator_user_id: CASHIER }, undefined, []);
    expect(await h.redeemer.redeem('v1', null)).toEqual({ kind: 'unknown' });
    expect(h.tenderLineFsm.confirmReversed).not.toHaveBeenCalled();
  });
});
