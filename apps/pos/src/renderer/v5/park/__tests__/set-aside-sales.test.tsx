/**
 * RTV-116 (design 32 §5) — the cashier's sales whose card charge the till could not record, on the
 * parked screen: shown as unrecorded, opened again to record the same charge.
 */
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

import type { CartParkBridgeAPI, ParkedSaleView } from '../../../../shared/cart/park-types';
import type {
  PaymentsListSetAsideResponse,
  PaymentsResumeSetAsideResponse,
  SetAsideSaleView,
} from '../../../../shared/payments/types';
import { ScanGuardHost, resetScanGuardForTests } from '../../../scan/ScanGuardHost';
import { formatHumanMoney } from '../../../ui/format/human-format';
import { ParkedSalesButton, useParkedCount } from '../ParkControls';
import { ParkedSalesScreen } from '../ParkedSalesScreen';
import { PARK_COPY } from '../park-copy';

const SALE: SetAsideSaleView = {
  payment_attempt_id: 'pa-1',
  line_count: 2,
  total_minor: 8_000,
  uncertain_card_minor: 5_000,
  set_aside_at: '2026-12-24T09:00:00.000Z',
};
const PARKED: ParkedSaleView = {
  cart_id: 'p1',
  label: null,
  line_count: 1,
  total_minor: 4_500,
  parked_at: '2026-12-24T08:00:00.000Z',
  stale: false,
};

function bridges(
  list: () => Promise<PaymentsListSetAsideResponse>,
  resume: PaymentsResumeSetAsideResponse = { kind: 'ok', cart_id: 'cart-1' },
  items: ParkedSaleView[] = [],
) {
  const parked = {
    listParked: () => Promise.resolve({ kind: 'parked_sales' as const, items }),
  } as unknown as CartParkBridgeAPI;
  const setAside = {
    listSetAside: vi.fn(list),
    resumeSetAside: vi.fn(() => Promise.resolve(resume)),
  };
  return { parked, setAside };
}

function show({ parked, setAside }: ReturnType<typeof bridges>) {
  const onResumed = vi.fn();
  render(
    <>
      <ScanGuardHost />
      <ParkedSalesScreen
        parked={parked}
        cart={null}
        setAside={setAside}
        onResumed={onResumed}
        onBackToSale={vi.fn()}
      />
    </>,
  );
  return onResumed;
}

const one = (): Promise<PaymentsListSetAsideResponse> =>
  Promise.resolve({ kind: 'ok', sales: [SALE] });
const section = (): Promise<HTMLElement> =>
  screen.findByRole('region', { name: PARK_COPY.cardHeading });

afterEach(() => {
  cleanup();
  resetScanGuardForTests();
});

describe('sales set aside with an unrecorded card charge', () => {
  it('shows the amount as unrecorded, warns not to charge again, and opens the sale', async () => {
    const b = bridges(one);
    const onResumed = show(b);
    const card = await section();
    expect(card).toHaveTextContent(`${PARK_COPY.cardTag} ${formatHumanMoney(5_000)}`);
    expect(card).toHaveTextContent('لا تكرر الخصم');
    // The ordinary list is empty, and the header still counts this sale.
    expect(screen.getByRole('heading', { level: 1 }).parentElement).toHaveTextContent('1');

    await userEvent.click(within(card).getByRole('button', { name: PARK_COPY.cardOpen }));
    expect(b.setAside.resumeSetAside).toHaveBeenCalledExactlyOnceWith({
      payment_attempt_id: 'pa-1',
    });
    await waitFor(() => {
      expect(onResumed).toHaveBeenCalledExactlyOnceWith('cart-1');
    });
  });

  it.each([
    ['attempt_already_started_on_terminal', PARK_COPY.cardFinishCurrent],
    ['attempt_terminal', PARK_COPY.generic],
  ] as const)(
    'refused with %s: stays here, says what to do and reads again',
    async (reason, copy) => {
      const b = bridges(one, { kind: 'refused', reason });
      const onResumed = show(b);
      await userEvent.click(within(await section()).getByRole('button'));
      expect(await screen.findByText(copy)).toBeInTheDocument();
      expect(onResumed).not.toHaveBeenCalled();
      expect(b.setAside.listSetAside).toHaveBeenCalledTimes(2);
    },
  );

  it('is absent when there is none', async () => {
    show(bridges(() => Promise.resolve({ kind: 'ok', sales: [] })));
    await screen.findByText(PARK_COPY.listEmpty);
    expect(screen.queryByTestId('set-aside-sales')).toBeNull();
  });

  it('a failed read is said, never shown as «none»', async () => {
    show(bridges(() => Promise.reject(new Error('ipc'))));
    expect(await screen.findByText(PARK_COPY.cardListFailed)).toBeInTheDocument();
  });
});

describe('the parked badge on the Sale', () => {
  function Badge({ b }: Readonly<{ b: ReturnType<typeof bridges> }>) {
    const { count } = useParkedCount(b.parked, b.setAside);
    return <ParkedSalesButton count={count} onOpen={vi.fn()} />;
  }

  it('counts them with the parked sales', async () => {
    render(<Badge b={bridges(one, undefined, [PARKED])} />);
    expect(await screen.findByText('2')).toBeInTheDocument();
  });

  it('shows no number when either read fails', async () => {
    const b = bridges(() => Promise.reject(new Error('ipc')), undefined, [PARKED]);
    render(<Badge b={b} />);
    await waitFor(() => {
      expect(b.setAside.listSetAside).toHaveBeenCalled();
    });
    expect(screen.getByRole('button')).toHaveTextContent(/^المبيعات المعلّقة$/);
  });
});

describe('RTV-170 — an unrecorded wallet or InstaPay payment on the parked screen', () => {
  it.each([
    ['mobile_wallet', PARK_COPY.walletTag],
    ['instapay', PARK_COPY.instapayTag],
  ] as const)('%s is named beside a card sale, under words that fit both', async (method, tag) => {
    const other: SetAsideSaleView = {
      ...SALE,
      payment_attempt_id: 'pa-2',
      uncertain_method: method,
    };
    show(bridges(() => Promise.resolve({ kind: 'ok', sales: [SALE, other] })));
    const region = await screen.findByRole('region', { name: PARK_COPY.outsideHeading });
    expect(region).toHaveTextContent(PARK_COPY.cardTag);
    expect(region).toHaveTextContent(`${tag} ${formatHumanMoney(5_000)}`);
    expect(region).toHaveTextContent('لا تطلب المبلغ من العميل مرة أخرى');
  });
});
