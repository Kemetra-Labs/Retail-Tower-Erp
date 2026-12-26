/**
 * RTV-116 (design 32 §4.8, §5) — a manager closes a sale whose card charge the till could not
 * record: the amount is never shown as paid, and closing needs the card machine checked first.
 */
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';

import type { RecoverySetAsideView } from '../../../../shared/operator/recovery';
import { formatCheckoutMoney } from '../../../ui/payments/format-checkout-money';
import { recoveryTileCount } from '../../manager/home/tile-counts';
import { RecoveryScreen } from '../RecoveryScreen';
import { RECOVERY_COPY, SET_ASIDE_OUTSIDE, recoveryOutsideCopy } from '../recovery-copy';
import {
  OWNER_ID,
  fakeBridges,
  heldCart,
  heldView,
  roster,
  stuckAttempt,
} from './__helpers__/recovery-fixtures';

const sale = (over: Partial<RecoverySetAsideView> = {}): RecoverySetAsideView => ({
  payment_attempt_id: 'attempt-9',
  cart_id: 'cart-9',
  owning_operator_id: OWNER_ID,
  own: false,
  line_count: 2,
  total_minor: 8_000,
  uncertain_card_minor: 5_000,
  cash_minor: 0,
  card_minor: 0,
  voucher_minor: 0,
  set_aside_at: '2026-12-24T09:00:00.000Z',
  ...over,
});

function show(...sales: RecoverySetAsideView[]) {
  const bridges = fakeBridges(heldView({ set_aside: sales }), roster({ [OWNER_ID]: 'أحمد' }));
  render(<RecoveryScreen bridges={bridges} />);
  return bridges;
}

const panel = (): Promise<HTMLElement> =>
  screen.findByRole('region', { name: RECOVERY_COPY.setAsideTitle });

/** Open the dialog, tick `labels`, type the PIN. */
async function confirmWith(user: ReturnType<typeof userEvent.setup>, labels: string[]) {
  await user.click(within(await panel()).getByRole('button', { name: RECOVERY_COPY.closeSale }));
  const dialog = await screen.findByRole('dialog', { name: RECOVERY_COPY.closeSale });
  await user.type(
    await within(dialog).findByLabelText(new RegExp(RECOVERY_COPY.pinLabel)),
    '135790',
  );
  for (const label of labels) {
    await user.click(within(dialog).getByRole('checkbox', { name: new RegExp(label) }));
  }
  return within(dialog).getByRole('button', { name: RECOVERY_COPY.approve });
}

afterEach(cleanup);

describe('RecoveryScreen — an unrecorded card charge', () => {
  it('names the amount as unrecorded, never as paid card money', async () => {
    show(sale());
    const scope = await panel();
    await waitFor(() => {
      expect(scope).toHaveTextContent('أحمد');
    });
    expect(scope).toHaveTextContent(`${RECOVERY_COPY.uncertainCard} ${formatCheckoutMoney(5_000)}`);
    expect(scope).not.toHaveTextContent(RECOVERY_COPY.card);
  });

  it('closes only after the card machine was checked, with the approval for that payment', async () => {
    const user = userEvent.setup();
    const bridges = show(sale());
    const approve = await confirmWith(user, []);
    expect(approve).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: RECOVERY_COPY.confirmUncertainCard }));
    expect(approve).toBeEnabled();
    await user.click(approve);

    expect(await screen.findByText(RECOVERY_COPY.closedSale)).toBeInTheDocument();
    expect(bridges.approval.request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        action_kind: 'recovery.cancel_attempt',
        subject_ref: 'attempt-9',
      }),
    );
    expect(bridges.recovery.cancelAttempt).toHaveBeenCalledExactlyOnceWith({
      payment_attempt_id: 'attempt-9',
      approval_id: 'approval-1',
      card_void_confirmed_on_terminal: true,
    });
  });

  it('with cash on the sale, the cash must be returned too', async () => {
    const user = userEvent.setup();
    const bridges = show(sale({ cash_minor: 3_000 }));
    const approve = await confirmWith(user, [RECOVERY_COPY.confirmUncertainCard]);
    expect(approve).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: new RegExp(RECOVERY_COPY.confirmCash) }));
    await user.click(approve);
    await waitFor(() => {
      expect(bridges.recovery.cancelAttempt).toHaveBeenCalledWith(
        expect.objectContaining({
          cash_returned_confirmed: true,
          card_void_confirmed_on_terminal: true,
        }),
      );
    });
  });

  it("the manager's own sale is explained, with no button", async () => {
    show(sale({ own: true }));
    const scope = await panel();
    expect(scope).toHaveTextContent(RECOVERY_COPY.ownSetAside);
    expect(within(scope).queryByRole('button')).toBeNull();
  });

  it('no panel when there is none', async () => {
    show();
    await screen.findByText(RECOVERY_COPY.noneHeld);
    expect(screen.queryByRole('region', { name: RECOVERY_COPY.setAsideTitle })).toBeNull();
  });
});

describe('an unrecorded card charge that could not be set aside (the stuck payment)', () => {
  it('is never shown as paid, cannot be completed, and closes after the machine is checked', async () => {
    const user = userEvent.setup();
    const bridges = fakeBridges(
      heldView({
        stuck: stuckAttempt({
          payment_attempt_id: 'attempt-9',
          cash_minor: 0,
          card_minor: 0,
          uncertain_card_minor: 5_000,
          remaining_minor: 5_000,
        }),
      }),
      roster({ [OWNER_ID]: 'أحمد' }),
    );
    render(<RecoveryScreen bridges={bridges} />);
    const scope = await screen.findByRole('region', { name: RECOVERY_COPY.stuckTitle });
    expect(await within(scope).findByText(RECOVERY_COPY.uncertainCard)).toBeInTheDocument();
    expect(within(scope).queryByRole('button', { name: RECOVERY_COPY.complete })).toBeNull();

    await user.click(within(scope).getByRole('button', { name: RECOVERY_COPY.cancelPayment }));
    const dialog = await screen.findByRole('dialog');
    await user.type(
      await within(dialog).findByLabelText(new RegExp(RECOVERY_COPY.pinLabel)),
      '135790',
    );
    const approve = within(dialog).getByRole('button', { name: RECOVERY_COPY.approve });
    expect(approve).toBeDisabled();
    await user.click(
      within(dialog).getByRole('checkbox', { name: RECOVERY_COPY.confirmUncertainCard }),
    );
    await user.click(approve);
    expect(await screen.findByText(RECOVERY_COPY.closedSale)).toBeInTheDocument();
    expect(bridges.recovery.cancelAttempt).toHaveBeenCalledExactlyOnceWith({
      payment_attempt_id: 'attempt-9',
      approval_id: 'approval-1',
      card_void_confirmed_on_terminal: true,
    });
  });
});

describe('RTV-170 — an unrecorded wallet or InstaPay payment', () => {
  const transfer = { methods: ['mobile_wallet' as const], with_card: false };

  it('asks for the store account and the money given back, never for the card machine', async () => {
    const user = userEvent.setup();
    const bridges = show(sale({ outside_payments: transfer }));
    const copy = recoveryOutsideCopy(transfer);
    const scope = await screen.findByRole('region', { name: SET_ASIDE_OUTSIDE.title });
    expect(scope).toHaveTextContent(`${copy.uncertain} ${formatCheckoutMoney(5_000)}`);
    expect(scope).not.toHaveTextContent('بطاقة غير مسجّلة');

    await user.click(within(scope).getByRole('button', { name: RECOVERY_COPY.closeSale }));
    const dialog = await screen.findByRole('dialog', { name: RECOVERY_COPY.closeSale });
    expect(dialog).toHaveTextContent(copy.closeBody);
    expect(dialog).not.toHaveTextContent('جهاز');
    await user.type(
      await within(dialog).findByLabelText(new RegExp(RECOVERY_COPY.pinLabel)),
      '135790',
    );
    const approve = within(dialog).getByRole('button', { name: RECOVERY_COPY.approve });
    expect(approve).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox', { name: copy.confirmUncertain }));
    await user.click(approve);
    expect(await screen.findByText(copy.closed)).toBeInTheDocument();
    // The same confirmation main has always required for money taken outside the till.
    expect(bridges.recovery.cancelAttempt).toHaveBeenCalledExactlyOnceWith({
      payment_attempt_id: 'attempt-9',
      approval_id: 'approval-1',
      card_void_confirmed_on_terminal: true,
    });
  });

  it('a sale with a card and a transfer names both', () => {
    const { confirmRecorded, confirmUncertain } = recoveryOutsideCopy({
      methods: ['instapay'],
      with_card: true,
    });
    for (const line of [confirmRecorded, confirmUncertain]) {
      expect(line).toContain('جهاز');
      expect(line).toContain('المبلغ المحوَّل');
    }
  });

  it('a card alone keeps the existing words', () => {
    expect(recoveryOutsideCopy(undefined)).toMatchObject({
      paid: RECOVERY_COPY.card,
      confirmRecorded: RECOVERY_COPY.confirmCard,
      closed: RECOVERY_COPY.closedSale,
    });
  });
});

describe('the manager home tile', () => {
  it('counts it with the held sales', () => {
    expect(recoveryTileCount(heldView({ set_aside: [sale()] }))?.figure).toBe(1);
    expect(recoveryTileCount(heldView({ held: [heldCart()], set_aside: [sale()] }))?.figure).toBe(
      2,
    );
  });
});
