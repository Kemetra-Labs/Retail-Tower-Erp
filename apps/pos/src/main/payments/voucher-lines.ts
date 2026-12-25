/**
 * RTV-102 (design 33) — what a voucher line says about the voucher at the authority.
 */
import type { PaymentTenderLineRow } from './repositories/payment-tender-lines.repository.js';

type VoucherFacts = Pick<
  PaymentTenderLineRow,
  'tender_type' | 'voucher_authority_redemption_id' | 'voucher_redeem_operator_user_id'
>;

/** The voucher may have been used: it was asked for, or its redemption is known. */
export function mayBeRedeemed(line: VoucherFacts): boolean {
  return (
    line.tender_type === 'internal_voucher' &&
    (line.voucher_authority_redemption_id !== null ||
      (line.voucher_redeem_operator_user_id ?? null) !== null)
  );
}

/**
 * The payment may not settle on these lines: an applied voucher is not redeemed, or a voucher is
 * still on its way back (sale finalization refuses a sale with a `reversal_pending` line).
 */
export function vouchersBlockSettle(
  lines: readonly Pick<
    PaymentTenderLineRow,
    'tender_type' | 'state' | 'voucher_authority_redemption_id'
  >[],
): boolean {
  return lines.some(
    (l) =>
      l.state === 'reversal_pending' ||
      (l.tender_type === 'internal_voucher' &&
        l.state === 'applied' &&
        l.voucher_authority_redemption_id === null),
  );
}
