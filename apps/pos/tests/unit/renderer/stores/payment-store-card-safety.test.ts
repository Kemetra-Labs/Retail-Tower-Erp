import { beforeEach, describe, expect, it } from 'vitest';

import {
  isCardChargeUnrecorded,
  usePaymentStore,
} from '../../../../src/renderer/stores/payment-store.js';
import type { PaymentAttemptRendererView } from '../../../../src/shared/payments/types.js';
import type { PaymentIntentEnvelope } from '../../../../src/shared/cart/handoff-envelope.js';

/**
 * RT-256 — the card-safety record (card lines applied, terminal void required)
 * belongs to the mounted handoff: it survives `clearAttempt` and a re-mount of
 * the same envelope, and never leaks into a different sale.
 */

function envelope(handoffId: string): PaymentIntentEnvelope {
  return {
    envelope_version: 'v1',
    handoff_action_id: handoffId,
    cart_id: 'cart-1',
    tenant_id: 't-1',
    branch_id: 'b-1',
    terminal_id: 'term-1',
    operator_session_id: 'sess-1',
    owning_operator_id: 'op-1',
    lines: [],
    discount_placeholders: [],
    subtotal_minor: 1500,
    created_at: '2026-10-07T12:00:00.000Z',
  };
}

beforeEach(() => {
  usePaymentStore.getState().reset();
});

describe('payment store — RT-256 card safety', () => {
  it('starts empty and ignores card facts while no envelope is mounted', () => {
    const store = usePaymentStore.getState();
    expect(store.cardSafety).toBeNull();
    store.recordCardApplied('tl-1');
    store.recordCardApplyAttempted();
    store.markCardVoidRequired();
    expect(usePaymentStore.getState().cardSafety).toBeNull();
  });

  it('records card lines once each and marks the void for the mounted handoff', () => {
    const store = usePaymentStore.getState();
    store.mount(envelope('h-1'));
    store.recordCardApplied('tl-1');
    store.recordCardApplied('tl-1');
    store.recordCardApplied('tl-2');
    store.markCardVoidRequired();
    expect(usePaymentStore.getState().cardSafety).toEqual({
      handoffId: 'h-1',
      appliedCardLineIds: ['tl-1', 'tl-2'],
      cardApplyAttempted: false,
      voidRequired: true,
      chargeUnrecorded: false,
    });
  });

  it('records that a card apply was attempted, whatever its outcome', () => {
    const store = usePaymentStore.getState();
    store.mount(envelope('h-1'));
    store.recordCardApplyAttempted();
    expect(usePaymentStore.getState().cardSafety).toEqual({
      handoffId: 'h-1',
      appliedCardLineIds: [],
      cardApplyAttempted: true,
      voidRequired: false,
      chargeUnrecorded: false,
    });
  });

  it('survives clearAttempt and a re-mount of the same handoff', () => {
    const store = usePaymentStore.getState();
    store.mount(envelope('h-1'));
    store.markCardVoidRequired();
    store.clearAttempt();
    store.mount(envelope('h-1'));
    expect(usePaymentStore.getState().cardSafety?.voidRequired).toBe(true);
  });

  it('is dropped when a different handoff is mounted, and on reset', () => {
    const store = usePaymentStore.getState();
    store.mount(envelope('h-1'));
    store.markCardVoidRequired();
    store.mount(envelope('h-2'));
    expect(usePaymentStore.getState().cardSafety).toBeNull();

    store.markCardVoidRequired();
    expect(usePaymentStore.getState().cardSafety?.handoffId).toBe('h-2');
    store.reset();
    expect(usePaymentStore.getState().cardSafety).toBeNull();
  });

  it('a stale record from another handoff is replaced, not extended', () => {
    usePaymentStore.setState({
      envelope: envelope('h-2'),
      cardSafety: {
        handoffId: 'h-1',
        appliedCardLineIds: ['tl-old'],
        cardApplyAttempted: true,
        voidRequired: true,
        chargeUnrecorded: false,
      },
    });
    usePaymentStore.getState().recordCardApplied('tl-new');
    expect(usePaymentStore.getState().cardSafety).toEqual({
      handoffId: 'h-2',
      appliedCardLineIds: ['tl-new'],
      cardApplyAttempted: false,
      voidRequired: false,
      chargeUnrecorded: false,
    });
  });

  describe('RTV-84 — a charge the till has not recorded', () => {
    const view = (tender_lines: PaymentAttemptRendererView['tender_lines']) => ({
      payment_attempt_id: 'pa-1',
      state: 'started' as const,
      envelope_subtotal_minor: 1500,
      started_at: '2026-12-24T12:00:00.000Z',
      tender_lines,
    });
    const line = (tender_type: 'cash' | 'external_card_terminal') => ({
      tender_line_id: `tl-${tender_type}`,
      tender_type,
      state: 'applied' as const,
      amount_applied_minor: 1500,
      apply_order: 1,
    });
    const unrecorded = (): boolean => isCardChargeUnrecorded(usePaymentStore.getState());

    beforeEach(() => {
      const store = usePaymentStore.getState();
      store.mount(envelope('h-1'));
      store.applyAttemptSnapshot(view([]));
      store.markCardChargeUnrecorded('pa-1');
    });

    it('stands until main shows the card line; a cash line does not end it', () => {
      expect(unrecorded()).toBe(true);
      usePaymentStore.getState().applyAttemptSnapshot(view([line('cash')]));
      expect(unrecorded()).toBe(true);
      usePaymentStore.getState().applyAttemptSnapshot(view([line('external_card_terminal')]));
      expect(unrecorded()).toBe(false);
    });

    it('ends when main confirms an apply, or when a cancel needs the terminal void', () => {
      usePaymentStore.getState().recordCardApplied('tl-1');
      expect(unrecorded()).toBe(false);
      usePaymentStore.getState().markCardChargeUnrecorded('pa-1');
      usePaymentStore.getState().markCardVoidRequired();
      expect(unrecorded()).toBe(false);
    });

    it('survives a re-mount of the same sale and never reaches another one', () => {
      usePaymentStore.getState().mount(envelope('h-1'));
      expect(unrecorded()).toBe(true);
      usePaymentStore.getState().mount(envelope('h-2'));
      expect(unrecorded()).toBe(false);
      // A late answer of the earlier sale's apply.
      usePaymentStore.getState().markCardChargeUnrecorded('pa-1');
      expect(unrecorded()).toBe(false);
    });
  });
});
