import { describe, expect, it, vi } from 'vitest';

import type { PaymentAttemptRow } from '../../repositories/payment-attempts.repository.js';
import type { PaymentTenderLineRow } from '../../repositories/payment-tender-lines.repository.js';
import { auditCancelledAttempt } from '../cancelled-attempt-audit.js';

/** RTV-170 — a cancelled sale's audit names what each reversed line was. */

const line = (over: Partial<PaymentTenderLineRow>): PaymentTenderLineRow =>
  ({ tender_type: 'external_card_terminal', ...over }) as PaymentTenderLineRow;

function run(linesAfter: PaymentTenderLineRow[], reversed: string[]) {
  const auditEmitter = {
    emitTenderReversed: vi.fn(),
    emitTenderReversalPending: vi.fn(),
    emitPaymentCancelled: vi.fn(),
  };
  auditCancelledAttempt({
    auditEmitter,
    row: { payment_attempt_id: 'attempt-1' } as PaymentAttemptRow,
    linesAfter,
    reversed_tender_line_ids: reversed,
    reversal_pending_tender_line_ids: [],
    cancelled_at: '2026-12-26T10:00:00.000Z',
    session_id: 'session-1',
  });
  return auditEmitter;
}

describe('auditCancelledAttempt', () => {
  it('names a wallet and an InstaPay line, and leaves a card line as it was', () => {
    const emitter = run(
      [
        line({ tender_line_id: 'wallet', external_method: 'mobile_wallet' }),
        line({ tender_line_id: 'instapay', external_method: 'instapay' }),
        line({ tender_line_id: 'card', external_method: null }),
      ],
      ['card', 'instapay', 'wallet'],
    );
    const [card, instapay, wallet] = emitter.emitTenderReversed.mock.calls.map(
      ([event]) => event as Record<string, unknown>,
    );
    expect(card).not.toHaveProperty('external_method');
    expect(instapay).toMatchObject({ external_method: 'instapay', manual_void_required: true });
    expect(wallet).toMatchObject({ external_method: 'mobile_wallet', manual_void_required: true });
    expect(emitter.emitPaymentCancelled).toHaveBeenCalledTimes(1);
  });

  it('skips a reversed id with no line and still records the cancel', () => {
    const emitter = run([], ['unknown']);
    expect(emitter.emitTenderReversed).not.toHaveBeenCalled();
    expect(emitter.emitPaymentCancelled).toHaveBeenCalledTimes(1);
  });
});
