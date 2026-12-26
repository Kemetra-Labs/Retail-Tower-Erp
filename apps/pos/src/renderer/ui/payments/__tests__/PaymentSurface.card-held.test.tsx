/**
 * RTV-116 (design 32 §5) — a card charge the till could not record is held in main, so the warning
 * survives a restart. While it is held the cashier records the same charge or sets the sale aside;
 * nothing on the screen asks what the machine answered, and nothing offers to cancel.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PaymentIntentEnvelope } from '../../../../shared/cart/handoff-envelope.js';
import type {
  PaymentsBridgeAPI,
  PaymentsSetAsideResponse,
  PaymentsStartResponse,
  ResumeStateView,
  TenderApplyResponse,
  TenderBridgeAPI,
} from '../../../../shared/bridge-api.js';
import type { PaymentAttemptRendererView } from '../../../../shared/payments/types.js';
import { useFeatureFlagsStore } from '../../../stores/feature-flags-store.js';
import { useOperatorSessionStore } from '../../../stores/operator-session-store.js';
import { signOutBlock, usePaymentStore } from '../../../stores/payment-store.js';
import { PaymentSurface } from '../PaymentSurface.js';
import type { SurfaceContext } from '../payment-surface-state.js';
import { handleSetAside } from '../surface-set-aside.js';

const NO_RECHARGE = 'لا تكرر الخصم';
const CANCEL = 'إلغاء';
const WARNING = 'payment-surface-card-unrecorded';
const ENTRY_WARNING = 'external-card-bridge-refusal';
const SET_ASIDE = 'payment-surface-set-aside';

const ENVELOPE: PaymentIntentEnvelope = {
  envelope_version: 'v1',
  cart_id: 'cart-001',
  operator_session_id: 'sess-001',
  owning_operator_id: 'op-001',
  tenant_id: 'tenant-001',
  branch_id: 'branch-001',
  terminal_id: 'terminal-001',
  lines: [],
  discount_placeholders: [],
  subtotal_minor: 5000,
  created_at: '2026-12-24T09:00:00.000Z',
  handoff_action_id: 'hid-001',
};

type Line = PaymentAttemptRendererView['tender_lines'][number];

const HELD: Line = {
  tender_line_id: 'tl-card',
  tender_type: 'external_card_terminal',
  state: 'applying',
  amount_applied_minor: 5000,
  apply_order: 1,
};
const RECORDED: Line = { ...HELD, state: 'applied', applied_at: '2026-12-24T09:59:30.000Z' };

const OPEN_SALE: ResumeStateView = {
  cart_id: 'cart-001',
  payment_attempt_id: 'pa-001',
  other_held_cart_count: 0,
};

/** A stand-in for main. */
interface FakeMain {
  lines: Line[];
  readable: boolean;
  resume: () => Promise<ResumeStateView>;
  start: () => Promise<PaymentsStartResponse>;
  apply: () => Promise<TenderApplyResponse>;
  setAside: () => Promise<PaymentsSetAsideResponse>;
}

function fakeMain(over: Partial<FakeMain> = {}): FakeMain {
  const main: FakeMain = {
    lines: [HELD],
    readable: true,
    resume: () => Promise.resolve(OPEN_SALE),
    start: () => Promise.resolve({ kind: 'ok', payment_attempt_id: 'pa-001' }),
    apply: () => {
      main.lines = [RECORDED];
      return Promise.resolve({
        kind: 'ok',
        tender_line_id: 'tl-card',
        applied_at: '2026-12-24T09:59:30.000Z',
      });
    },
    setAside: () => Promise.resolve({ kind: 'ok' }),
    ...over,
  };
  return main;
}

function renderSurface(main: FakeMain) {
  const start = vi.fn(() => main.start());
  const setAside = vi.fn<PaymentsBridgeAPI['setAside']>(() => main.setAside());
  const onSetAside = vi.fn();
  render(
    <PaymentSurface
      _testBridge={{
        payments: {
          start,
          read: () =>
            main.readable
              ? Promise.resolve({
                  kind: 'ok',
                  payment_attempt: {
                    payment_attempt_id: 'pa-001',
                    state: 'started',
                    envelope_subtotal_minor: 5000,
                    started_at: '2026-12-24T09:59:00.000Z',
                    tender_lines: main.lines,
                  },
                })
              : Promise.reject(new Error('ipc')),
          setAside,
          cancel: () => Promise.resolve({ kind: 'refused', reason: 'card_charge_unresolved' }),
        } as unknown as PaymentsBridgeAPI,
        tender: { apply: () => main.apply() } as unknown as TenderBridgeAPI,
        operator: { getResumeState: () => main.resume() },
      }}
      onBackToSale={() => Promise.resolve(true)}
      backToSaleEligibility="returnable"
      onNewSale={vi.fn()}
      onSetAside={onSetAside}
    />,
  );
  return { start, setAside, onSetAside };
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
  });
}

async function press(testId: string): Promise<void> {
  fireEvent.click(screen.getByTestId(testId));
  await settle();
}

function flags(cardTender: boolean): void {
  useFeatureFlagsStore.getState().hydrate({
    cardTender,
    cart: true,
    payments: true,
    saleFinalization: true,
    productSearch: true,
  });
}

beforeEach(() => {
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
        started_at: '2026-12-24T08:00:00.000Z',
      },
    },
  });
  usePaymentStore.getState().mount(ENVELOPE);
  flags(true);
});

afterEach(() => {
  cleanup();
  useOperatorSessionStore.setState({ state: { kind: 'signedOut' } });
  usePaymentStore.getState().reset();
  usePaymentStore.setState({ unrecordedCardCharges: [] });
  useFeatureFlagsStore.getState().reset();
});

describe('RTV-116 — Checkout after a restart, with a held card charge', () => {
  it('warns on arrival, before any method is chosen, and closes the other methods', async () => {
    const { start } = renderSurface(fakeMain());
    await settle();

    const warning = screen.getByTestId(WARNING);
    expect(warning).toHaveTextContent(NO_RECHARGE);
    expect(warning).toHaveAttribute('data-tone', 'danger');
    expect(warning).not.toHaveTextContent(CANCEL);
    expect(screen.getByTestId('tender-cash')).toBeDisabled();
    expect(screen.getByTestId('payment-surface-back')).toBeDisabled();
    // Nothing says an amount was recorded, or to cancel: main refuses a cancel now.
    expect(screen.queryByTestId('payment-surface-back-blocked')).toBeNull();
    expect(start).not.toHaveBeenCalled();
  });

  it('records the same charge on the same payment', async () => {
    const { start } = renderSurface(fakeMain());
    await settle();
    await press('tender-external-card');
    expect(screen.getByTestId(ENTRY_WARNING)).toHaveTextContent(NO_RECHARGE);
    await press('external-card-confirm');

    expect(screen.getByTestId('payment-surface-confirm')).toBeEnabled();
    expect(screen.queryByTestId(WARNING)).toBeNull();
    expect(screen.queryByTestId(ENTRY_WARNING)).toBeNull();
    expect(screen.queryByTestId(SET_ASIDE)).toBeNull();
    expect(start).not.toHaveBeenCalled();
  });

  it('can still be recorded after card payment was switched off', async () => {
    flags(false);
    renderSurface(fakeMain());
    await settle();
    await press('tender-external-card');
    expect(screen.getByTestId('external-card-confirm')).toBeEnabled();
  });

  it('unreadable: says not to charge again and offers only the check, then shows the charge', async () => {
    const main = fakeMain({ readable: false });
    renderSurface(main);
    await settle();
    const notice = screen.getByTestId('payment-surface-reread-notice');
    expect(notice).toHaveTextContent(NO_RECHARGE);

    main.readable = true;
    await press('payment-surface-reread');
    expect(screen.getByTestId(ENTRY_WARNING)).toHaveTextContent(NO_RECHARGE);
  });

  it('a payment open on another sale is left alone', async () => {
    renderSurface(
      fakeMain({ resume: () => Promise.resolve({ ...OPEN_SALE, cart_id: 'cart-other' }) }),
    );
    await settle();
    expect(screen.queryByTestId(WARNING)).toBeNull();
    expect(usePaymentStore.getState().paymentSlice).toBeNull();
  });

  it('if the arrival read failed, choosing a method finds the open payment instead of failing', async () => {
    let asked = 0;
    renderSurface(
      fakeMain({
        resume: () => {
          asked += 1;
          return asked === 1 ? Promise.reject(new Error('ipc')) : Promise.resolve(OPEN_SALE);
        },
        start: () =>
          Promise.resolve({ kind: 'refused', reason: 'attempt_already_started_on_terminal' }),
      }),
    );
    await settle();
    await press('tender-cash');
    expect(screen.getByTestId(WARNING)).toHaveTextContent(NO_RECHARGE);
    expect(screen.queryByTestId('payment-surface-bridge-refusal')).toBeNull();
    expect(screen.getByTestId('tender-cash')).toBeDisabled();
  });
});

describe('RTV-170 — a held wallet or InstaPay payment', () => {
  it.each([
    ['mobile_wallet', 'tender-mobile-wallet', 'المحفظة'],
    ['instapay', 'tender-instapay', 'إنستاباي'],
  ] as const)(
    '%s: warns in its own words and only its own tile records it, even switched off',
    async (method, tile, name) => {
      renderSurface(fakeMain({ lines: [{ ...HELD, external_method: method }] }));
      await settle();
      const warning = screen.getByTestId(WARNING);
      expect(warning).toHaveTextContent(name);
      expect(warning).toHaveTextContent('لا تطلبه من العميل مرة أخرى');
      expect(warning).not.toHaveTextContent('البطاقة');
      expect(warning).not.toHaveTextContent(CANCEL);
      expect(screen.getByTestId('tender-external-card')).toBeDisabled();
      expect(screen.getByTestId('tender-cash')).toBeDisabled();

      await press(tile);
      expect(screen.getByTestId(ENTRY_WARNING)).toHaveTextContent(name);
      await press('external-card-confirm');
      expect(screen.getByTestId('payment-surface-confirm')).toBeEnabled();
      expect(screen.queryByTestId(WARNING)).toBeNull();
    },
  );

  it('sign-out names the transfer, not a card', async () => {
    renderSurface(fakeMain({ lines: [{ ...HELD, external_method: 'instapay' }] }));
    await settle();
    expect(signOutBlock(usePaymentStore.getState())).toBe('uncertain_transfer');
  });
});

describe('RTV-116 — setting the sale aside', () => {
  it('replaces «إلغاء» once main holds the charge, and leaves only after main set it aside', async () => {
    const main = fakeMain({
      lines: [],
      resume: () => Promise.resolve({ ...OPEN_SALE, payment_attempt_id: null }),
    });
    main.apply = () => {
      main.lines = [HELD];
      return Promise.resolve({ kind: 'refused', reason: 'internal_error' });
    };
    const { setAside, onSetAside } = renderSurface(main);
    await settle();
    await press('tender-external-card');
    // Nothing charged yet, as far as the till knows: the ordinary way out.
    expect(screen.getByTestId('payment-surface-cancel')).toBeEnabled();
    expect(screen.queryByTestId(SET_ASIDE)).toBeNull();

    await press('external-card-confirm');
    expect(screen.getByTestId(ENTRY_WARNING)).not.toHaveTextContent(CANCEL);
    expect(screen.queryByTestId('payment-surface-cancel')).toBeNull();
    expect(onSetAside).not.toHaveBeenCalled();

    await press(SET_ASIDE);
    expect(setAside).toHaveBeenCalledExactlyOnceWith({ payment_attempt_id: 'pa-001' });
    expect(onSetAside).toHaveBeenCalledOnce();
  });

  it.each([
    [
      'refused',
      () => Promise.resolve({ kind: 'refused' as const, reason: 'internal_error' as const }),
    ],
    ['lost', () => Promise.reject(new Error('ipc'))],
  ])('%s: stays on the payment, says so, and can be pressed again', async (_, setAside) => {
    const { onSetAside } = renderSurface(fakeMain({ setAside }));
    await settle();
    await press(SET_ASIDE);
    expect(onSetAside).not.toHaveBeenCalled();
    expect(screen.getByTestId('payment-surface-bridge-refusal')).toHaveTextContent(
      'تعذّر تعليق البيع',
    );
    expect(screen.getByTestId(WARNING)).toHaveTextContent(NO_RECHARGE);
    expect(screen.getByTestId(SET_ASIDE)).toBeEnabled();
  });

  it('a second press while main is answering sends nothing more', async () => {
    const { setAside } = renderSurface(fakeMain({ setAside: () => new Promise(() => undefined) }));
    await settle();
    await press(SET_ASIDE);
    fireEvent.click(screen.getByTestId(SET_ASIDE));
    expect(setAside).toHaveBeenCalledOnce();
  });

  it.each([
    ['no bridge', { bridge: null }],
    ['no payment', { paymentAttemptId: null }],
    ['a set-aside already in flight', { isSettingAside: true }],
  ])('%s: nothing is asked of main', async (_, over) => {
    const setAside = vi.fn();
    const setIsSettingAside = vi.fn();
    await handleSetAside({
      bridge: { payments: { setAside } },
      paymentAttemptId: 'pa-001',
      isSettingAside: false,
      setBridgeRefusalCopy: vi.fn(),
      setIsSettingAside,
      props: {},
      ...over,
    } as unknown as SurfaceContext);
    expect(setAside).not.toHaveBeenCalled();
    expect(setIsSettingAside).not.toHaveBeenCalled();
  });

  it('offers only the read while the card answer is unknown, never a cancel main would refuse', async () => {
    const main = fakeMain({
      lines: [],
      resume: () => Promise.resolve({ ...OPEN_SALE, payment_attempt_id: null }),
    });
    main.apply = () => {
      main.lines = [HELD];
      main.readable = false;
      return Promise.reject(new Error('ipc'));
    };
    renderSurface(main);
    await settle();
    await press('tender-external-card');
    await press('external-card-confirm');
    expect(screen.getByTestId('payment-surface-reread-notice')).toHaveTextContent(NO_RECHARGE);
    expect(screen.queryByTestId('payment-surface-cancel')).toBeNull();
    expect(screen.queryByTestId(SET_ASIDE)).toBeNull();

    main.readable = true;
    await press('payment-surface-reread');
    expect(screen.queryByTestId('payment-surface-cancel')).toBeNull();
    expect(screen.getByTestId(SET_ASIDE)).toBeEnabled();
  });

  it('a cancel main refused over a held charge never leads to recording it', async () => {
    const main = fakeMain({
      lines: [],
      resume: () => Promise.resolve({ ...OPEN_SALE, payment_attempt_id: null }),
      apply: () => Promise.resolve({ kind: 'refused', reason: 'internal_error' }),
    });
    renderSurface(main);
    await settle();
    await press('tender-external-card');
    await press('external-card-confirm');
    // Main holds the charge after all (the screen read it too early).
    main.lines = [HELD];
    await press('payment-surface-cancel');
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد الإلغاء' }));
    await settle();
    expect(screen.getByTestId('payment-surface-bridge-refusal')).toHaveTextContent(
      'ولا تسجّل مبلغًا أُلغي على الجهاز',
    );
    expect(screen.queryByTestId('external-card-confirm')).toBeNull();
    expect(screen.queryByTestId(WARNING)).toBeNull();
    expect(screen.getByTestId(SET_ASIDE)).toBeEnabled();
  });

  it('when main could not hold the charge, «إلغاء» stays as before', async () => {
    const main = fakeMain({
      lines: [],
      resume: () => Promise.resolve({ ...OPEN_SALE, payment_attempt_id: null }),
      apply: () => Promise.resolve({ kind: 'refused', reason: 'internal_error' }),
    });
    renderSurface(main);
    await settle();
    await press('tender-external-card');
    await press('external-card-confirm');
    expect(screen.getByTestId(ENTRY_WARNING)).toHaveTextContent(`«${CANCEL}»`);
    expect(screen.getByTestId('payment-surface-cancel')).toBeEnabled();
    expect(screen.queryByTestId(SET_ASIDE)).toBeNull();
  });
});
