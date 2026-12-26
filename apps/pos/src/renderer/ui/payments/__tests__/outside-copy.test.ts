import { describe, expect, it } from 'vitest';

import {
  backReasonCopy,
  cancelCopy,
  kindOfLine,
  kindOfMethod,
  methodOfKind,
  outsideCopy,
} from '../outside-copy.js';
import { BACK_REASON_COPY } from '../payment-surface-logic.js';

/** RTV-170 — which words and which tile go with a card, a wallet and an InstaPay payment. */
describe('outside-copy', () => {
  it('maps a tile to its method and back', () => {
    expect(methodOfKind('mobile_wallet')).toBe('mobile_wallet');
    expect(methodOfKind('instapay')).toBe('instapay');
    expect(methodOfKind('external_card_terminal')).toBeUndefined();
    expect(methodOfKind(null)).toBeUndefined();
    expect(kindOfMethod('instapay')).toBe('instapay');
    expect(kindOfMethod(undefined)).toBe('external_card_terminal');
  });

  it('puts a recorded line on its own tile', () => {
    expect(
      kindOfLine({ tender_type: 'external_card_terminal', external_method: 'mobile_wallet' }),
    ).toBe('mobile_wallet');
    expect(kindOfLine({ tender_type: 'external_card_terminal' })).toBe('external_card_terminal');
    expect(kindOfLine({ tender_type: 'cash' })).toBe('cash');
  });

  it('never sends the cashier of a wallet or InstaPay payment to the card machine', () => {
    for (const method of ['mobile_wallet', 'instapay'] as const) {
      expect(Object.values(outsideCopy(method)).join(' ')).not.toMatch(/بطاق|شبكة/);
    }
    expect(outsideCopy(undefined).instruction).toContain('جهاز البطاقات');
  });

  it('says on a cancel what is still to undo: the card, the transfer, or both', () => {
    const card = cancelCopy(['card']);
    const transfer = cancelCopy(['instapay']);
    const mixed = cancelCopy(['card', 'mobile_wallet']);
    expect(cancelCopy([])).toBe(card);
    expect(card.body).toContain('الجهاز');
    expect(transfer.body).not.toContain('جهاز');
    expect(mixed.body).toContain('جهاز البطاقات');
    expect(mixed.body).toContain('المبلغ المحوَّل');
  });

  it('keeps the other Back reasons as they are', () => {
    expect(backReasonCopy('card_void', ['mobile_wallet'])).toBe(
      cancelCopy(['mobile_wallet']).after,
    );
    const other = (Object.keys(BACK_REASON_COPY) as (keyof typeof BACK_REASON_COPY)[]).find(
      (reason) => reason !== 'card_void',
    );
    if (other === undefined) throw new Error('no other reason');
    expect(backReasonCopy(other, ['instapay'])).toBe(BACK_REASON_COPY[other]);
  });
});
