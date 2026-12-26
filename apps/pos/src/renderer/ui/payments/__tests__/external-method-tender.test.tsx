/**
 * RTV-170 — the wallet and InstaPay tiles: hidden until their own switch is on, recorded as
 * themselves at the exact amount, and worded for money the customer sent, never for a card machine.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  PaymentsBridgeAPI,
  TenderApplyRequest,
  TenderBridgeAPI,
} from '../../../../shared/bridge-api.js';
import type { PaymentAttemptRendererView } from '../../../../shared/payments/types.js';
import { useFeatureFlagsStore } from '../../../stores/feature-flags-store.js';
import { useOperatorSessionStore } from '../../../stores/operator-session-store.js';
import { outsideKinds, usePaymentStore } from '../../../stores/payment-store.js';
import { expectNoAxeViolations } from '../../../test-utils/axe-config.js';
import { TenderPicker } from '../../../v5/checkout/TenderPicker.js';
import { PaymentSurface } from '../PaymentSurface.js';
import { backReasonCopy, cancelCopy, outsideCopy } from '../outside-copy.js';
import {
  makeEnvelope,
  pickTender,
  resetTenderSurface,
  type TenderFlags,
} from './__helpers__/tender-gate-fixtures.js';

type Line = PaymentAttemptRendererView['tender_lines'][number];

const METHODS = [
  ['mobile_wallet', 'tender-mobile-wallet', { walletTender: true }, 'محفظة إلكترونية'],
  ['instapay', 'tender-instapay', { instapayTender: true }, 'إنستاباي'],
] as const;

afterEach(resetTenderSurface);

function tileIds(): (string | null)[] {
  return within(screen.getByRole('radiogroup', { name: 'طريقة الدفع' }))
    .getAllByRole('radio')
    .map((tile) => tile.getAttribute('data-testid'));
}

describe('RTV-170 TenderPicker', () => {
  it('shows neither tile by default', () => {
    render(<TenderPicker envelope={makeEnvelope()} onTenderSelect={vi.fn()} cardEnabled />);
    expect(tileIds()).toEqual(['tender-cash', 'tender-external-card', 'tender-voucher']);
  });

  it('shows them between the card and the voucher, and selects each as itself', async () => {
    const onTenderSelect = vi.fn();
    const { container } = render(
      <TenderPicker
        envelope={makeEnvelope()}
        onTenderSelect={onTenderSelect}
        cardEnabled
        walletEnabled
        instapayEnabled
      />,
    );
    expect(tileIds()).toEqual([
      'tender-cash',
      'tender-external-card',
      'tender-mobile-wallet',
      'tender-instapay',
      'tender-voucher',
    ]);
    fireEvent.click(screen.getByTestId('tender-mobile-wallet'));
    fireEvent.click(screen.getByTestId('tender-instapay'));
    expect(onTenderSelect.mock.calls).toEqual([['mobile_wallet'], ['instapay']]);
    await expectNoAxeViolations(container);
  });
});

/** A main that keeps what `tender.apply` recorded. */
function mountSurface(
  flags: TenderFlags,
  apply?: () => Promise<never>,
): { sent: TenderApplyRequest[]; cancel: ReturnType<typeof vi.fn> } {
  const sent: TenderApplyRequest[] = [];
  const lines: Line[] = [];
  const cancel = vi.fn(() =>
    Promise.resolve({
      kind: 'ok' as const,
      cancelled_at: '2026-12-26T10:00:00.000Z',
      reversed_tender_line_ids: lines.map((l) => l.tender_line_id),
      reversal_pending_tender_line_ids: [],
    }),
  );
  const envelope = makeEnvelope();
  useOperatorSessionStore.setState({
    state: {
      kind: 'signedIn',
      session: {
        id: 'sess-001',
        operator_id: 'op-001',
        display_name: 'أحمد',
        role: 'cashier',
        tenant_id: 'tenant-001',
        branch_id: 'branch-001',
        started_at: '2026-12-26T08:00:00.000Z',
      },
    },
  });
  usePaymentStore.getState().mount(envelope);
  useFeatureFlagsStore.getState().hydrate({ cart: true, payments: true, ...flags });
  render(
    <PaymentSurface
      _testBridge={{
        payments: {
          start: () => Promise.resolve({ kind: 'ok', payment_attempt_id: 'pa-001' }),
          read: () =>
            Promise.resolve({
              kind: 'ok',
              payment_attempt: {
                payment_attempt_id: 'pa-001',
                state: 'started',
                envelope_subtotal_minor: envelope.subtotal_minor,
                started_at: '2026-12-26T09:59:00.000Z',
                tender_lines: [...lines],
              },
            }),
          cancel,
        } as unknown as PaymentsBridgeAPI,
        tender: {
          apply: (req: TenderApplyRequest) => {
            sent.push(req);
            if (apply !== undefined) return apply();
            lines.push({
              tender_line_id: `tl-${String(lines.length + 1)}`,
              tender_type: req.tender_type,
              ...(req.external_method === undefined
                ? {}
                : { external_method: req.external_method }),
              state: 'applied',
              amount_applied_minor: req.amount_applied_minor,
              applied_at: '2026-12-26T09:59:30.000Z',
              apply_order: lines.length + 1,
            });
            return Promise.resolve({
              kind: 'ok',
              tender_line_id: `tl-${String(lines.length)}`,
              applied_at: '2026-12-26T09:59:30.000Z',
            });
          },
        } as unknown as TenderBridgeAPI,
      }}
      onBackToSale={() => Promise.resolve(true)}
      onNewSale={vi.fn()}
    />,
  );
  return { sent, cancel };
}

async function press(testId: string): Promise<void> {
  fireEvent.click(screen.getByTestId(testId), { detail: 1 });
  await act(async () => {
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
  });
}

describe.each(METHODS)('RTV-170 PaymentSurface — %s', (method, tile, on, label) => {
  it('off: no tile, even with card on', async () => {
    await pickTender({ cardTender: true }, 'tender-external-card');
    expect(screen.queryByTestId(tile)).toBeNull();
  });

  it('on: records the exact amount as itself, with the typed reference', async () => {
    const { sent } = mountSurface(on);
    await press(tile);
    const entry = screen.getByTestId('external-card-terminal-entry');
    expect(entry).toHaveTextContent(outsideCopy(method).instruction);
    expect(entry).not.toHaveTextContent('جهاز');
    fireEvent.change(within(entry).getByRole('textbox'), { target: { value: 'A1B2C3' } });
    await press('external-card-confirm');
    expect(sent).toEqual([
      expect.objectContaining({
        tender_type: 'external_card_terminal',
        external_method: method,
        amount_applied_minor: makeEnvelope().subtotal_minor,
        external_reference: 'A1B2C3',
      }),
    ]);
    expect(screen.getByTestId('payment-surface')).toHaveTextContent(label);
    expect(screen.getByTestId('payment-surface-confirm')).toBeEnabled();
  });

  it('lost answer: says not to ask the customer again, and closes every other tile', async () => {
    mountSurface({ ...on, cardTender: true }, () => Promise.reject(new Error('ipc')));
    await press(tile);
    await press('external-card-confirm');
    expect(screen.getByTestId('external-card-bridge-refusal')).toHaveTextContent(
      outsideCopy(method).unrecorded,
    );
    expect(screen.getByTestId('tender-external-card')).toBeDisabled();
    expect(screen.getByTestId('tender-cash')).toBeDisabled();
    expect(screen.getByTestId(tile)).toBeEnabled();
  });

  it('cancel: the money goes back to the customer first, before and after', async () => {
    const { cancel } = mountSurface(on, () => Promise.reject(new Error('ipc')));
    await press(tile);
    await press('external-card-confirm');
    await press('payment-surface-cancel');
    expect(cancel).not.toHaveBeenCalled();
    const copy = cancelCopy([method]);
    expect(screen.getByRole('dialog')).toHaveTextContent(copy.title);
    expect(screen.getByRole('dialog')).not.toHaveTextContent('جهاز');
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد الإلغاء' }));
    await press('payment-surface');
    expect(cancel).toHaveBeenCalledOnce();
    expect(screen.getByTestId('payment-surface')).toHaveTextContent(copy.after);
  });
});

describe('RTV-170 — what a cancel leaves outside', () => {
  it('a card alone keeps the existing words; a mix names both', () => {
    expect(cancelCopy(['card'])).toEqual(cancelCopy([]));
    expect(cancelCopy(['card']).body).not.toContain('المحوَّل');
    const mixed = cancelCopy(['card', 'instapay']);
    for (const text of [mixed.title, mixed.after]) {
      expect(text).toContain('المحوَّل');
      expect(text).toMatch(/بطاق/);
    }
    expect(backReasonCopy('card_void', ['mobile_wallet'])).toBe(cancelCopy(['instapay']).after);
  });

  it('remembers a wallet and a card used in one Checkout, and forgets them for the next sale', () => {
    cleanup();
    usePaymentStore.getState().mount(makeEnvelope());
    const store = usePaymentStore.getState();
    store.recordCardApplyAttempted('mobile_wallet');
    store.recordCardApplyAttempted();
    expect([...outsideKinds(usePaymentStore.getState())].sort()).toEqual(['card', 'mobile_wallet']);
    usePaymentStore.getState().mount({
      ...makeEnvelope(),
      cart_id: 'cart-next',
      handoff_action_id: 'hid-next',
    });
    expect(outsideKinds(usePaymentStore.getState())).toEqual([]);
  });
});
