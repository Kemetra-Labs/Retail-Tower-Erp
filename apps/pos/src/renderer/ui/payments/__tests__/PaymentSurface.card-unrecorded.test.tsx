/**
 * RTV-84 — the card machine is standalone: it charges the customer before the
 * till records anything. A recording that is refused or has no answer must never
 * read as "charge again": the till reads the payment back, says what it knows,
 * and keeps the warning for this sale until the card is recorded or cancelled.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PaymentIntentEnvelope } from '../../../../shared/cart/handoff-envelope.js';
import type { PaymentAttemptRendererView } from '../../../../shared/payments/types.js';
import type {
  PaymentsBridgeAPI,
  PaymentsReadResponse,
  TenderApplyResponse,
  TenderBridgeAPI,
} from '../../../../shared/bridge-api.js';
import { useFeatureFlagsStore } from '../../../stores/feature-flags-store.js';
import { useOperatorSessionStore } from '../../../stores/operator-session-store.js';
import { usePaymentStore } from '../../../stores/payment-store.js';
import { PaymentSurface } from '../PaymentSurface.js';
import { installCartStoreSignOutHook } from '../../../stores/cart-signout-hook.js';

const NO_RECHARGE = 'لا تكرر الخصم';
const TRY_AGAIN = 'يرجى المحاولة مرة أخرى';
const WARNING = 'payment-surface-card-unrecorded';
const ENTRY_WARNING = 'external-card-bridge-refusal';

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

type Lines = PaymentAttemptRendererView['tender_lines'];

const CARD_LINES: Lines = [
  {
    tender_line_id: 'tl-card',
    tender_type: 'external_card_terminal',
    state: 'applied',
    amount_applied_minor: 5000,
    applied_at: '2026-12-24T09:59:30.000Z',
    apply_order: 1,
  },
];

/** A stand-in for main: `lines` is what it has recorded. */
interface FakeMain {
  lines: Lines;
  /** The attempt main has open; a session end closes one with no money on it. */
  attemptId?: string;
  readable: 'yes' | 'unreachable' | 'no_session';
  apply: () => Promise<TenderApplyResponse>;
}

/** How many times the till asked main to record a payment line. */
let applies = 0;

function bridgeFor(main: FakeMain): { payments: PaymentsBridgeAPI; tender: TenderBridgeAPI } {
  const read = (): Promise<PaymentsReadResponse> => {
    if (main.readable === 'unreachable') return Promise.reject(new Error('ipc'));
    if (main.readable === 'no_session') {
      return Promise.resolve({ kind: 'refused', reason: 'no_session' });
    }
    return Promise.resolve({
      kind: 'ok',
      payment_attempt: {
        payment_attempt_id: main.attemptId ?? 'pa-001',
        state: 'started',
        envelope_subtotal_minor: 5000,
        started_at: '2026-12-24T09:59:00.000Z',
        tender_lines: main.lines,
      },
    });
  };
  return {
    payments: {
      start: vi.fn(() =>
        Promise.resolve({ kind: 'ok', payment_attempt_id: main.attemptId ?? 'pa-001' }),
      ),
      read: vi.fn(read),
      confirm: vi.fn(),
      cancel: vi.fn(() =>
        Promise.resolve({
          kind: 'ok',
          cancelled_at: '2026-12-24T10:00:00.000Z',
          reversed_tender_line_ids: [],
          reversal_pending_tender_line_ids: [],
        }),
      ),
    } as unknown as PaymentsBridgeAPI,
    tender: {
      apply: () => {
        applies += 1;
        return main.apply();
      },
    } as unknown as TenderBridgeAPI,
  };
}

const lost = (): Promise<TenderApplyResponse> => Promise.reject(new Error('answer lost'));
const refused = (): Promise<TenderApplyResponse> =>
  Promise.resolve({ kind: 'refused', reason: 'internal_error' });

function renderSurface(main: FakeMain): void {
  render(
    <PaymentSurface
      _testBridge={bridgeFor(main)}
      onBackToSale={() => Promise.resolve(true)}
      backToSaleEligibility="returnable"
      onNewSale={vi.fn()}
    />,
  );
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  });
}

async function choose(tile: 'tender-external-card' | 'tender-cash'): Promise<void> {
  fireEvent.click(screen.getByTestId(tile));
  await settle();
}

async function press(testId: string): Promise<void> {
  fireEvent.click(screen.getByTestId(testId));
  await settle();
}

/** «إلغاء», then the M-P7 confirm. */
async function cancelPayment(): Promise<void> {
  await press('payment-surface-cancel');
  fireEvent.click(screen.getByRole('button', { name: 'تأكيد الإلغاء' }));
  await settle();
}

function signIn(): void {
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
}

/** The session ends and the same cashier signs in again: `envelope` is the sale they get back. */
function signInAgain(main: FakeMain, envelope: PaymentIntentEnvelope): void {
  cleanup();
  const detach = installCartStoreSignOutHook();
  useOperatorSessionStore.setState({ state: { kind: 'signedOut' } });
  detach();
  signIn();
  usePaymentStore.getState().mount(envelope);
  main.attemptId = 'pa-002';
  main.readable = 'yes';
  renderSurface(main);
}

/** The cashier charged the card and presses the button; main answers as `main.apply` says. */
async function recordCard(main: FakeMain): Promise<void> {
  renderSurface(main);
  await choose('tender-external-card');
  await press('external-card-confirm');
}

beforeEach(() => {
  applies = 0;
  signIn();
  usePaymentStore.getState().mount(ENVELOPE);
  useFeatureFlagsStore.getState().hydrate({
    cardTender: true,
    cart: true,
    payments: true,
    saleFinalization: true,
    productSearch: true,
  });
});

afterEach(() => {
  cleanup();
  useOperatorSessionStore.setState({ state: { kind: 'signedOut' } });
  usePaymentStore.getState().reset();
  usePaymentStore.setState({ unrecordedCardCharges: [] });
  useFeatureFlagsStore.getState().reset();
  vi.restoreAllMocks();
});

describe('RTV-84 — a card charged but not recorded is never offered as a new charge', () => {
  it('a lost answer whose payment was recorded goes on to settle, with nothing to record again', async () => {
    const main: FakeMain = { lines: [], readable: 'yes', apply: lost };
    main.apply = () => {
      main.lines = CARD_LINES;
      return lost();
    };
    await recordCard(main);

    expect(await screen.findByTestId('payment-surface-confirm')).toBeEnabled();
    expect(screen.queryByTestId('external-card-confirm')).toBeNull();
    expect(screen.queryByTestId(ENTRY_WARNING)).toBeNull();
    expect(screen.queryByTestId(WARNING)).toBeNull();
    expect(applies).toBe(1);
  });

  it.each([
    ['refused', refused],
    ['lost', lost],
  ] as const)(
    '%s and not recorded: says not to charge again and keeps the recording button',
    async (_, apply) => {
      const main: FakeMain = { lines: [], readable: 'yes', apply };
      await recordCard(main);

      const warning = await screen.findByTestId(ENTRY_WARNING);
      expect(warning).toHaveTextContent(NO_RECHARGE);
      expect(screen.getByTestId('payment-surface')).not.toHaveTextContent(TRY_AGAIN);
      // «أكمل العملية على جهاز البطاقات» would send the cashier back to the card machine.
      expect(screen.queryByTestId('external-card-instruction')).toBeNull();
      // One warning at a time.
      expect(screen.queryByTestId(WARNING)).toBeNull();

      // Typing the reference does not take the warning away.
      fireEvent.change(screen.getByTestId('external-card-reference-input'), {
        target: { value: 'A1' },
      });
      expect(screen.getByTestId(ENTRY_WARNING)).toHaveTextContent(NO_RECHARGE);

      // The same button records it; the warning is then gone.
      main.apply = () => {
        main.lines = CARD_LINES;
        return Promise.resolve({
          kind: 'ok',
          tender_line_id: 'tl-card',
          applied_at: '2026-12-24T09:59:30.000Z',
        });
      };
      await press('external-card-confirm');
      expect(await screen.findByTestId('payment-surface-confirm')).toBeEnabled();
      expect(applies).toBe(2);
      expect(screen.queryByTestId(ENTRY_WARNING)).toBeNull();
      expect(screen.queryByTestId(WARNING)).toBeNull();
    },
  );

  it('unreadable: says it cannot tell, offers only the check, then follows what main says', async () => {
    const main: FakeMain = { lines: [], readable: 'yes', apply: lost };
    main.apply = () => {
      main.readable = 'unreachable';
      return lost();
    };
    await recordCard(main);

    const notice = await screen.findByTestId('payment-surface-reread-notice');
    expect(notice).toHaveTextContent('تعذّر التأكد من تسجيل مبلغ البطاقة');
    expect(notice).toHaveTextContent('لا تكرر الخصم');
    // It must not claim the amount was recorded (M-P15).
    expect(notice).not.toHaveTextContent('تم تسجيل المبلغ');
    expect(screen.queryByTestId('external-card-confirm')).toBeNull();

    main.readable = 'yes';
    await press('payment-surface-reread');
    // Not recorded: the cashier is still on the card entry, one press from recording it.
    expect(screen.getByTestId(ENTRY_WARNING)).toHaveTextContent(NO_RECHARGE);
    expect(screen.getByTestId('external-card-confirm')).toBeEnabled();
  });

  it('the session ended: the sign-in line comes with the warning, which names no step', async () => {
    const main: FakeMain = { lines: [], readable: 'yes', apply: lost };
    main.apply = () => {
      main.readable = 'no_session';
      return Promise.resolve({ kind: 'refused', reason: 'no_session' });
    };
    await recordCard(main);
    expect(screen.getByTestId('payment-surface-bridge-refusal')).toHaveTextContent('انتهت الجلسة');
    const warning = screen.getByTestId(WARNING);
    expect(warning).toHaveTextContent('لا تكرر الخصم على الجهاز');
    // Nothing can be recorded from this session, so it does not say to choose the card.
    expect(warning).not.toHaveTextContent('بطاقة»');
  });

  it('stays after Esc and on the card entry opened again; Back and other methods are closed', async () => {
    await recordCard({ lines: [], readable: 'yes', apply: refused });

    fireEvent.keyDown(window, { key: 'Escape' });
    await settle();
    const warning = screen.getByTestId(WARNING);
    expect(warning).toHaveTextContent(NO_RECHARGE);
    expect(warning).toHaveAttribute('data-tone', 'danger');
    // Nothing beside it suggests just choosing a payment method.
    expect(screen.queryByTestId('payment-surface-commit-reason')).toBeNull();
    expect(screen.getByTestId('payment-surface-back')).toBeDisabled();

    for (const tile of ['tender-cash', 'tender-voucher']) {
      expect(screen.getByTestId(tile)).toBeDisabled();
      expect(screen.getByTestId(tile)).toHaveTextContent('غير متاحة حاليًا');
    }

    await choose('tender-external-card');
    expect(screen.getByTestId(ENTRY_WARNING)).toHaveTextContent(NO_RECHARGE);
    expect(screen.queryByTestId('external-card-instruction')).toBeNull();
  });

  it('stays after leaving Checkout and coming back, readable or not', async () => {
    const main: FakeMain = { lines: [], readable: 'yes', apply: refused };
    await recordCard(main);
    cleanup();
    renderSurface(main);
    await settle();
    expect(screen.getByTestId(WARNING)).toHaveTextContent(NO_RECHARGE);
    expect(screen.getByTestId('payment-surface-back')).toBeDisabled();

    cleanup();
    main.readable = 'unreachable';
    renderSurface(main);
    await settle();
    expect(screen.getByTestId('payment-surface-reread-notice')).toHaveTextContent(
      'تعذّر التأكد من تسجيل مبلغ البطاقة',
    );
  });

  it('a cancel hands over to the line about cancelling on the card machine (M-P13)', async () => {
    await recordCard({ lines: [], readable: 'yes', apply: refused });
    await cancelPayment();
    expect(screen.getByTestId('payment-surface-back-blocked')).toHaveTextContent(
      'ألغِ العملية على جهاز البطاقات قبل أي خصم جديد',
    );
    expect(screen.queryByTestId(WARNING)).toBeNull();
    // The customer may now pay another way.
    expect(screen.getByTestId('tender-cash')).toBeEnabled();
  });

  it('after that cancel, a new charge that is not recorded is warned about again', async () => {
    await recordCard({ lines: [], readable: 'yes', apply: refused });
    await cancelPayment();
    await choose('tender-external-card');
    expect(screen.queryByTestId(ENTRY_WARNING)).toBeNull();
    await press('external-card-confirm');
    expect(screen.getByTestId(ENTRY_WARNING)).toHaveTextContent(NO_RECHARGE);
  });

  it('an answer that is lost after a cancel changes nothing', async () => {
    let lose: () => void = () => undefined;
    await recordCard({
      lines: [],
      readable: 'yes',
      apply: () =>
        new Promise((_, reject) => {
          lose = () => {
            reject(new Error('answer lost'));
          };
        }),
    });
    // The card is already charged, so the sale may not be changed meanwhile.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('payment-surface-back')).toBeDisabled();
    await choose('tender-external-card');
    await cancelPayment();
    lose();
    await settle();
    expect(screen.queryByTestId(WARNING)).toBeNull();
    expect(screen.getByTestId('payment-surface-back-blocked')).toHaveTextContent(
      'ألغِ العملية على جهاز البطاقات قبل أي خصم جديد',
    );
    expect(screen.getByTestId('tender-cash')).toBeEnabled();
  });

  it('an answer that is lost after Esc opens the card entry again', async () => {
    let lose: () => void = () => undefined;
    await recordCard({
      lines: [],
      readable: 'yes',
      apply: () =>
        new Promise((_, reject) => {
          lose = () => {
            reject(new Error('answer lost'));
          };
        }),
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    await choose('tender-cash');
    lose();
    await settle();
    expect(screen.getByTestId(ENTRY_WARNING)).toHaveTextContent(NO_RECHARGE);
    expect(screen.getByTestId('external-card-confirm')).toBeEnabled();
  });

  describe('after the session ended and the same cashier signed in again', () => {
    const SAME_CART: PaymentIntentEnvelope = { ...ENVELOPE, handoff_action_id: 'hid-002' };

    it('the same sale still warns, and can be recorded', async () => {
      const main: FakeMain = { lines: [], readable: 'yes', apply: refused };
      await recordCard(main);
      signInAgain(main, SAME_CART);
      await settle();
      expect(screen.getByTestId(WARNING)).toHaveTextContent(NO_RECHARGE);
      expect(screen.getByTestId('tender-cash')).toBeDisabled();
      expect(screen.getByTestId('payment-surface-back')).toBeDisabled();

      await choose('tender-external-card');
      expect(screen.getByTestId(ENTRY_WARNING)).toHaveTextContent(NO_RECHARGE);
      expect(screen.queryByTestId('external-card-instruction')).toBeNull();
      main.apply = () => {
        main.lines = CARD_LINES;
        return Promise.resolve({
          kind: 'ok',
          tender_line_id: 'tl-card',
          applied_at: '2026-12-24T10:09:30.000Z',
        });
      };
      await press('external-card-confirm');
      expect(await screen.findByTestId('payment-surface-confirm')).toBeEnabled();
      expect(screen.queryByTestId(WARNING)).toBeNull();
    });

    it('its cancel still asks first, and still asks for the void on the card machine', async () => {
      const main: FakeMain = { lines: [], readable: 'yes', apply: refused };
      await recordCard(main);
      signInAgain(main, SAME_CART);
      await choose('tender-external-card');
      await cancelPayment();
      expect(screen.getByTestId('payment-surface-back-blocked')).toHaveTextContent(
        'ألغِ العملية على جهاز البطاقات قبل أي خصم جديد',
      );
      expect(screen.queryByTestId(WARNING)).toBeNull();
      expect(screen.getByTestId('tender-cash')).toBeEnabled();
    });

    it('an answer lost only after the session ended is still remembered', async () => {
      let lose: () => void = () => undefined;
      const main: FakeMain = {
        lines: [],
        readable: 'yes',
        apply: () =>
          new Promise((_, reject) => {
            lose = () => {
              reject(new Error('answer lost'));
            };
          }),
      };
      await recordCard(main);
      signInAgain(main, SAME_CART);
      lose();
      await settle();
      expect(screen.getByTestId(WARNING)).toHaveTextContent(NO_RECHARGE);
    });

    it('a different amount owed cannot be recorded as that charge; only the cancel is left', async () => {
      const main: FakeMain = { lines: [], readable: 'yes', apply: refused };
      await recordCard(main);
      signInAgain(main, { ...SAME_CART, subtotal_minor: 4000 });
      await choose('tender-external-card');
      expect(screen.getByTestId(ENTRY_WARNING)).toHaveTextContent('المبلغ المستحق تغيّر');
      expect(screen.getByTestId('external-card-confirm')).toBeDisabled();
      expect(screen.getByTestId('payment-surface-cancel')).toBeEnabled();
    });

    it('another sale is not affected', async () => {
      const main: FakeMain = { lines: [], readable: 'yes', apply: refused };
      await recordCard(main);
      signInAgain(main, { ...SAME_CART, cart_id: 'cart-002' });
      await settle();
      expect(screen.queryByTestId(WARNING)).toBeNull();
      expect(screen.getByTestId('tender-cash')).toBeEnabled();
      await choose('tender-external-card');
      expect(screen.getByTestId('external-card-instruction')).toBeInTheDocument();
    });
  });

  it('a normal card payment never shows the warning, not even while it is being recorded', async () => {
    let answer: (r: TenderApplyResponse) => void = () => undefined;
    const main: FakeMain = {
      lines: [],
      readable: 'yes',
      apply: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    };
    await recordCard(main);
    expect(screen.queryByTestId(ENTRY_WARNING)).toBeNull();
    expect(screen.queryByTestId(WARNING)).toBeNull();
    main.lines = CARD_LINES;
    answer({ kind: 'ok', tender_line_id: 'tl-card', applied_at: '2026-12-24T09:59:30.000Z' });
    await settle();
    expect(await screen.findByTestId('payment-surface-confirm')).toBeEnabled();
    expect(screen.queryByTestId(WARNING)).toBeNull();
  });
});
