/**
 * RTV-116 — the uncertain card charge (design 32 §2).
 *
 * The card machine is standalone: it may have charged the customer when the till fails to record
 * the payment. That charge is kept as an `external_card_terminal` line in `applying`, which no sum
 * counts as money and every "live tender" rule already treats as money that may have moved.
 *
 * While an attempt holds one, the only things that may happen to it are: the same charge is
 * recorded, the sale is set aside or opened again, or a manager closes it.
 */
import type { PaymentTenderLineRow } from './repositories/payment-tender-lines.repository.js';

type LineFacts = Pick<PaymentTenderLineRow, 'tender_type' | 'state'>;

/** The attempt's unrecorded card charge, if any. There is at most one. */
export function heldCardLine<L extends LineFacts>(lines: readonly L[]): L | undefined {
  return lines.find((l) => l.tender_type === 'external_card_terminal' && l.state === 'applying');
}
