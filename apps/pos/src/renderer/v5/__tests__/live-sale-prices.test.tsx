/** RTV-20 — what the cashier sees when the price list stops an add, a quantity change or a payment. */
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

import type { CartBridgeAPI, CatalogueBridgeAPI } from '../../../shared/bridge-api';
import type { ProductSnapshotDisplay } from '../../../shared/catalogue/product-snapshot';
import { NO_PRICE_LABEL, SALE_ADD_FAILED_MESSAGE } from '../../scan/scan-messages';
import { useScanNoticeStore } from '../../scan/scan-notice-store';
import { useCartStore } from '../../stores/cart-store';
import { useCatalogueSearchStore } from '../../stores/catalogueSearchStore';
import { useFeatureFlagsStore } from '../../stores/feature-flags-store';
import { useOperatorSessionStore } from '../../stores/operator-session-store';
import { LiveSaleWorkspace } from '../sale/LiveSaleWorkspace';
import { LiveSearchResults } from '../sale/LiveSearchResults';

const PRODUCT: ProductSnapshotDisplay = {
  product_id: 'p-1',
  display_name_ar: 'بنادول',
  price_minor: 1500,
  active: true,
  controlled_substance: false,
  prescription_required: false,
};

const added = (line: string, more: Record<string, unknown> = {}) => ({
  kind: 'ok',
  line_id: line,
  merged: false,
  version: 1,
  display_name: `صنف ${line}`,
  unit_price_minor: 1500,
  line_subtotal_minor: 1500,
  quantity: 1,
  ...more,
});
const refused = (reason: string) => ({ kind: 'refused', reason });

const add = vi.fn();
const update = vi.fn();
const handoff = vi.fn();
const snapshot = vi.fn();

function renderSale(): void {
  const cart = {
    create: vi.fn().mockResolvedValue({ kind: 'ok', cart_id: 'cart-1' }),
    lines: { add, update, remove: vi.fn(), setNote: vi.fn() },
    discountPlaceholders: { add: vi.fn(), remove: vi.fn() },
    void: vi.fn(),
    handoff,
    snapshot,
    subscribe: vi.fn(),
    undoLast: vi.fn(),
  } as unknown as CartBridgeAPI;
  const catalogue = {
    lookupBarcode: vi.fn().mockResolvedValue({ kind: 'one', product: PRODUCT }),
    freshness: vi.fn().mockResolvedValue({ kind: 'ok', last_success_at: null, is_empty: true }),
    refresh: vi.fn().mockResolvedValue(refused('no_session')),
  } as unknown as CatalogueBridgeAPI;
  render(
    <LiveSaleWorkspace cartBridge={cart} catalogueBridge={catalogue} onPaymentContinue={vi.fn()} />,
  );
}

const scan = (): Promise<void> =>
  userEvent.type(
    screen.getByRole('textbox', { name: 'حقل التقاط مسح الباركود' }),
    '6223004355218{Enter}',
  );
const row = (line: string): Promise<HTMLElement> =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-line-id="${line}"]`);
    if (found === null) throw new Error(`line ${line} is not in the cart`);
    return found;
  });

beforeEach(() => {
  vi.resetAllMocks();
  useFeatureFlagsStore.setState({ cart: true, productSearch: true, payments: true });
  useOperatorSessionStore.getState().hydrateSignedIn({
    id: 'session-1',
    operator_id: 'op-1',
    display_name: 'صيدلي',
    role: 'cashier',
    tenant_id: 'tenant-1',
    branch_id: 'branch-1',
    started_at: '2026-12-24T10:00:00Z',
  });
});
afterEach(() => {
  cleanup();
  useCartStore.getState().reset();
  useCatalogueSearchStore.getState().reset();
  useFeatureFlagsStore.getState().reset();
  useOperatorSessionStore.getState().reset();
  useScanNoticeStore.setState({ message: null, seq: 0 });
});

describe('prices from the price list on the Sale', () => {
  it.each([
    ['no_price', /لا يوجد سعر ساري لهذا الصنف/],
    ['pricing_out_of_date', /الأسعار على هذا الجهاز تحتاج إلى تحديث/],
  ])('says why a scan is refused %s', async (reason, message) => {
    add.mockResolvedValue(refused(reason));
    renderSale();
    await scan();
    await waitFor(() => {
      expect(useScanNoticeStore.getState().message).toMatch(message);
    });
  });

  it('marks a line that lost its price at the next scan, and clears it when the price is back', async () => {
    add
      .mockResolvedValueOnce(added('1'))
      .mockResolvedValueOnce(added('2', { unsellable_line_ids: ['1'] }))
      .mockResolvedValueOnce(added('2', { merged: true, quantity: 2, version: 2 }));
    renderSale();
    await scan();
    expect(within(await row('1')).queryByText(NO_PRICE_LABEL)).toBeNull();
    await scan();
    await row('2');
    expect(within(await row('1')).getByText(NO_PRICE_LABEL)).toBeInTheDocument();
    expect(within(await row('2')).queryByText(NO_PRICE_LABEL)).toBeNull();
    await scan();
    await waitFor(() => {
      expect(screen.queryByText(NO_PRICE_LABEL)).toBeNull();
    });
  });

  it('says to scan again when more units cannot join the old price', async () => {
    add.mockResolvedValue(added('1'));
    update.mockResolvedValue(refused('price_changed'));
    renderSale();
    await scan();
    await userEvent.click(await screen.findByRole('button', { name: 'زيادة كمية صنف 1' }));
    expect(await screen.findByText(/امسح الصنف مرة أخرى لإضافة كمية أخرى/)).toBeInTheDocument();
  });

  it('holds the payment, and one request at a time, until the added unit has its answer', async () => {
    add.mockResolvedValue(added('1'));
    let answer: (res: unknown) => void = () => undefined;
    update.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    renderSale();
    await scan();
    const more = await screen.findByRole('button', { name: 'زيادة كمية صنف 1' });
    await userEvent.click(more);
    await userEvent.click(more);
    const pay = screen.getByRole('button', { name: /تسليم السلة/ });
    expect(pay).toBeDisabled();
    expect(update).toHaveBeenCalledTimes(1);
    answer({ kind: 'ok', version: 2 });
    await waitFor(() => {
      expect(pay).toBeEnabled();
    });
    handoff.mockResolvedValue(refused('invalid_transition'));
    await userEvent.click(pay);
    expect(handoff).toHaveBeenCalledWith(
      expect.objectContaining({ per_line_versions: [{ line_id: '1', version: 2 }] }),
    );
  });

  it('adds the unit at the version a scan just ahead of it gave the line', async () => {
    let answer: (res: unknown) => void = () => undefined;
    add
      .mockResolvedValueOnce(added('1'))
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    update.mockResolvedValue({ kind: 'ok', version: 3 });
    renderSale();
    await scan();
    await row('1');
    await scan();
    await waitFor(() => {
      expect(add).toHaveBeenCalledTimes(2);
    });
    await userEvent.click(screen.getByRole('button', { name: 'زيادة كمية صنف 1' }));
    expect(update).not.toHaveBeenCalled();
    answer(added('1', { merged: true, quantity: 2, version: 2 }));
    await waitFor(() => {
      expect(update).toHaveBeenCalledWith(expect.objectContaining({ version: 2 }));
    });
  });

  it('keeps the reason of a refused unit when a scan behind it lands', async () => {
    let answer: (res: unknown) => void = () => undefined;
    add.mockResolvedValueOnce(added('1')).mockResolvedValueOnce(added('2'));
    update.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    renderSale();
    await scan();
    await userEvent.click(await screen.findByRole('button', { name: 'زيادة كمية صنف 1' }));
    await scan();
    expect(add).toHaveBeenCalledTimes(1);
    answer(refused('price_changed'));
    await row('2');
    expect(screen.getByText(/امسح الصنف مرة أخرى لإضافة كمية أخرى/)).toBeInTheDocument();
    // The scan came after the unit, so it can still be undone.
    expect(await screen.findByRole('button', { name: /تراجع/ })).toBeInTheDocument();
  });

  it.each([
    ['is refused for another reason', () => Promise.resolve(refused('version_conflict'))],
    ['fails', () => Promise.reject(new Error('gone'))],
  ])('says so when the added unit %s', async (_name, respond) => {
    add.mockResolvedValue(added('1'));
    update.mockImplementation(respond);
    renderSale();
    await scan();
    await userEvent.click(await screen.findByRole('button', { name: 'زيادة كمية صنف 1' }));
    expect(await screen.findByText(SALE_ADD_FAILED_MESSAGE)).toBeInTheDocument();
  });

  it('names the line to remove when the payment is refused', async () => {
    add.mockResolvedValue(added('1'));
    handoff.mockResolvedValue(refused('line_unsellable'));
    snapshot.mockResolvedValue({
      kind: 'ok',
      snapshot: {
        cart_id: 'cart-1',
        state: 'editing',
        paid: false,
        envelope: null,
        discount_placeholders: [],
        lines: [
          {
            line_id: '1',
            display_name: 'صنف 1',
            quantity: 1,
            unit_price_minor: 1500,
            line_subtotal_minor: 1500,
            note: null,
            version: 1,
            controlled_substance: false,
            prescription_required: false,
            unsellable: true,
          },
        ],
      },
    });
    renderSale();
    await scan();
    await row('1');
    await userEvent.click(screen.getByRole('button', { name: /تسليم السلة/ }));
    expect(await screen.findByText(/احذفه لإكمال الدفع/)).toBeInTheDocument();
    expect(await within(await row('1')).findByText(NO_PRICE_LABEL)).toBeInTheDocument();
  });

  it('drops the refused payment message once the cashier changes the sale', async () => {
    add
      .mockResolvedValueOnce(added('1'))
      .mockResolvedValueOnce(added('1', { merged: true, quantity: 2, version: 2 }));
    handoff.mockResolvedValue(refused('pricing_out_of_date'));
    renderSale();
    await scan();
    await row('1');
    await userEvent.click(screen.getByRole('button', { name: /تسليم السلة/ }));
    const message = await screen.findByText(/الأسعار على هذا الجهاز تحتاج إلى تحديث/);
    await scan();
    await waitFor(() => {
      expect(message).not.toBeInTheDocument();
    });
  });

  it('shows a search result without a price as such', () => {
    render(
      <LiveSearchResults
        state={{ kind: 'results', items: [{ ...PRODUCT, price_minor: null }], truncated: false }}
        onSelect={vi.fn()}
        onRecover={vi.fn()}
      />,
    );
    expect(screen.getByRole('option')).toHaveTextContent(NO_PRICE_LABEL);
  });
});
