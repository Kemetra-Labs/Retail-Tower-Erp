import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import '@testing-library/jest-dom/vitest';

import type { ProductSnapshotDisplay } from '../../../shared/catalogue/product-snapshot';
import type {
  LostDemandBridgeAPI,
  LostDemandRecordResponse,
} from '../../../shared/lost-demand/types';
import { SCAN_ANCHOR_ID } from '../../scan/scan-anchor';
import { useAvailabilityStore } from '../../stores/availability-store';
import type { CatalogueSearchState } from '../../stores/catalogueSearchStore';
import { LostDemandAction } from '../sale/lost-demand/LostDemandAction';
import { useLostDemandScanStore } from '../sale/lost-demand/lost-demand-store';
import { LiveProductRail } from '../sale/LiveProductRail';

/**
 * RT-1836 — «طلبه عميل ولم يتوفر»: an explicit, keyboard-reachable, non-blocking record of a customer request
 * the store could not sell. The panel is inline (never a dialog), Arabic RTL, pre-fills an unknown scan or an
 * out-of-stock result, screens a typed description before anything is queued (never echoing it), confirms
 * with «تم التسجيل», and touches nothing but `lostDemand.record` (no cart call).
 */

const OUT_ID = '0192f5a2-3b4c-7d8e-9f01-0000000000f1';
const IN_ID = '0192f5a2-3b4c-7d8e-9f01-0000000000f2';
const product = (id: string, name: string): ProductSnapshotDisplay => ({
  product_id: id,
  display_name_ar: name,
  price_minor: 1500,
  active: true,
  controlled_substance: false,
  prescription_required: false,
});
const RESULTS: CatalogueSearchState = {
  kind: 'results',
  items: [product(IN_ID, 'بنادول'), product(OUT_ID, 'كونجستال')],
  truncated: false,
};

let record: Mock<LostDemandBridgeAPI['record']>;
let cartCalls: Mock;

beforeEach(() => {
  record = vi.fn(() => Promise.resolve<LostDemandRecordResponse>({ kind: 'recorded' }));
  cartCalls = vi.fn();
  // Any cart call would be a bug: the record never touches the sale.
  (window as unknown as { api: unknown }).api = {
    cart: new Proxy({}, { get: () => cartCalls }),
  };
  useLostDemandScanStore.getState().clear();
  useAvailabilityStore.getState().reset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (window as unknown as { api?: unknown }).api;
});

function renderAction(searchState: CatalogueSearchState = { kind: 'idle' }) {
  return render(
    <div dir="rtl" lang="ar">
      <input id={SCAN_ANCHOR_ID} aria-label="scan" />
      <LostDemandAction searchState={searchState} bridge={{ record }} />
    </div>,
  );
}

async function openWithKeyboard(user: ReturnType<typeof userEvent.setup>) {
  screen.getByLabelText('scan').focus();
  await user.tab();
  const toggle = screen.getByRole('button', { name: 'طلبه عميل ولم يتوفر' });
  expect(toggle).toHaveFocus();
  await user.keyboard('{Enter}');
  return screen.getByRole('region', { name: 'تسجيل صنف طلبه عميل ولم يتوفر' });
}

describe('RT-1836 — lost-demand action', () => {
  it('opens an inline Arabic panel from the keyboard, never a dialog', async () => {
    const user = userEvent.setup();
    renderAction();
    const panel = await openWithKeyboard(user);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(panel.closest('[dir]')).toHaveAttribute('dir', 'rtl');
    expect(within(panel).getByRole('group', { name: 'الصنف المطلوب' })).toBeInTheDocument();
    expect(within(panel).getByRole('radio', { name: 'نفد من المخزون' })).toBeInTheDocument();
    expect(within(panel).getByRole('radio', { name: 'لا نبيعه' })).toBeChecked();
    expect(within(panel).getByRole('group', { name: 'الكمية المطلوبة' })).toHaveTextContent('1');
    expect(screen.getByRole('button', { name: 'طلبه عميل ولم يتوفر' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('pre-fills an unknown scan and records it with Enter; cart untouched, toast shown', async () => {
    useLostDemandScanStore.getState().rememberUnknownScan('6221000000099');
    const user = userEvent.setup();
    renderAction();
    const panel = await openWithKeyboard(user);
    const barcode = within(panel).getByRole('radio', { name: /الباركود الممسوح/ });
    expect(barcode).toBeChecked();
    expect(barcode).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(record).toHaveBeenCalledWith({
      item_kind: 'barcode',
      barcode: '6221000000099',
      reason: 'not_carried',
      quantity: 1,
    });
    expect(await screen.findByText('تم التسجيل')).toBeInTheDocument();
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.getByLabelText('scan')).toHaveFocus();
    expect(useLostDemandScanStore.getState().lastUnknownBarcode).toBeNull();
    expect(cartCalls).not.toHaveBeenCalled();
  });

  it('offers an out-of-stock search result as a product, reason out of stock, quantity stepper', async () => {
    useAvailabilityStore.setState({ states: { [OUT_ID]: 'out', [IN_ID]: 'in_stock' } });
    const user = userEvent.setup();
    renderAction(RESULTS);
    const panel = await openWithKeyboard(user);
    expect(within(panel).queryByText('بنادول')).toBeNull(); // in stock: not offered
    expect(within(panel).getByRole('radio', { name: /كونجستال/ })).toBeChecked();
    expect(within(panel).getByRole('radio', { name: 'نفد من المخزون' })).toBeChecked();
    await user.click(within(panel).getByRole('button', { name: 'زيادة الكمية' }));
    await user.click(within(panel).getByRole('button', { name: 'زيادة الكمية' }));
    await user.click(within(panel).getByRole('button', { name: 'تسجيل' }));
    expect(record).toHaveBeenCalledWith({
      item_kind: 'product',
      product_id: OUT_ID,
      reason: 'out_of_stock',
      quantity: 3,
    });
  });

  it('screens a typed description before anything is queued, never echoing it', async () => {
    const user = userEvent.setup();
    renderAction();
    const panel = await openWithKeyboard(user);
    await user.click(within(panel).getByRole('radio', { name: 'وصف قصير' }));
    const field = within(panel).getByLabelText('وصف الصنف');
    expect(field).toHaveAttribute('data-scan-target', 'note');
    await user.type(field, 'call 01012345678');
    await user.click(within(panel).getByRole('button', { name: 'تسجيل' }));
    const alert = within(panel).getByRole('alert');
    expect(alert).toHaveTextContent('لا يُقبل هذا الوصف');
    expect(alert.textContent).not.toContain('0101');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(record).not.toHaveBeenCalled();

    await user.clear(field);
    await user.type(field, 'a');
    await user.keyboard('{Enter}');
    expect(within(panel).getByRole('alert')).toHaveTextContent('حرفين على الأقل');
    expect(record).not.toHaveBeenCalled();

    await user.clear(field);
    await user.type(field, '  مظلة   زرقاء ');
    await user.keyboard('{Enter}');
    expect(record).toHaveBeenCalledWith({
      item_kind: 'text',
      description: 'مظلة زرقاء',
      reason: 'not_carried',
      quantity: 1,
    });
  });

  it('pre-fills a typed search that found nothing, but not a digits-only code', async () => {
    const user = userEvent.setup();
    const { unmount } = renderAction({ kind: 'not_found', query: 'مظلة' });
    let panel = await openWithKeyboard(user);
    await user.click(within(panel).getByRole('radio', { name: 'وصف قصير' }));
    expect(within(panel).getByLabelText('وصف الصنف')).toHaveValue('مظلة');
    unmount();
    renderAction({ kind: 'not_found', query: '0101234567' });
    panel = await openWithKeyboard(user);
    await user.click(within(panel).getByRole('radio', { name: 'وصف قصير' }));
    expect(within(panel).getByLabelText('وصف الصنف')).toHaveValue('');
  });

  it('keeps the panel open with a generic message when main refuses; Esc closes it', async () => {
    record.mockResolvedValueOnce({ kind: 'refused', reason: 'failed' });
    useLostDemandScanStore.getState().rememberUnknownScan('123');
    const user = userEvent.setup();
    renderAction();
    const panel = await openWithKeyboard(user);
    await user.keyboard('{Enter}');
    expect(await within(panel).findByRole('alert')).toHaveTextContent('تعذّر التسجيل');
    expect(useLostDemandScanStore.getState().lastUnknownBarcode).toBe('123');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.getByLabelText('scan')).toHaveFocus();
  });

  it('keeps a newer unknown scan offered when the older one is recorded', async () => {
    useLostDemandScanStore.getState().rememberUnknownScan('111');
    const user = userEvent.setup();
    renderAction();
    await openWithKeyboard(user);
    useLostDemandScanStore.getState().rememberUnknownScan('222'); // scanned while the panel is open
    await user.keyboard('{Enter}');
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ barcode: '111' }));
    expect(await screen.findByText('تم التسجيل')).toBeInTheDocument();
    expect(useLostDemandScanStore.getState().lastUnknownBarcode).toBe('222');
  });

  it('a submission that completes after its panel was dismissed does not close a reopened panel', async () => {
    let finish: (answer: LostDemandRecordResponse) => void = () => undefined;
    record.mockImplementationOnce(
      () =>
        new Promise<LostDemandRecordResponse>((resolve) => {
          finish = resolve;
        }),
    );
    useLostDemandScanStore.getState().rememberUnknownScan('111');
    const user = userEvent.setup();
    renderAction();
    await openWithKeyboard(user);
    await user.keyboard('{Enter}');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('region')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'طلبه عميل ولم يتوفر' }));
    expect(
      screen.getByRole('region', { name: 'تسجيل صنف طلبه عميل ولم يتوفر' }),
    ).toBeInTheDocument();
    await act(async () => {
      finish({ kind: 'recorded' });
      await Promise.resolve();
    });
    expect(
      screen.getByRole('region', { name: 'تسجيل صنف طلبه عميل ولم يتوفر' }),
    ).toBeInTheDocument();
    expect(useLostDemandScanStore.getState().lastUnknownBarcode).toBeNull();
  });

  it('records while the terminal is offline: the answer is main’s local queue, not the network', async () => {
    const onLine = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    useLostDemandScanStore.getState().rememberUnknownScan('6221000000099');
    const user = userEvent.setup();
    renderAction();
    await openWithKeyboard(user);
    await user.keyboard('{Enter}');
    expect(await screen.findByText('تم التسجيل')).toBeInTheDocument();
    onLine.mockRestore();
  });

  it('the toast clears by itself', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useLostDemandScanStore.getState().rememberUnknownScan('1');
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    renderAction();
    await openWithKeyboard(user);
    await user.keyboard('{Enter}');
    expect(await screen.findByText('تم التسجيل')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    await waitFor(() => {
      expect(screen.queryByText('تم التسجيل')).toBeNull();
    });
  });

  it('renders nothing when the preload has no lostDemand namespace', () => {
    const { container } = render(<LostDemandAction searchState={{ kind: 'idle' }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('sits on the Sale command bar status line', () => {
    render(
      <LiveProductRail
        state={{ kind: 'idle' }}
        freshness="updated"
        lastSuccessAt={null}
        feedback="idle"
        refreshing={false}
        onRefresh={vi.fn()}
        onSearch={vi.fn()}
        onScan={vi.fn()}
        onSelect={vi.fn()}
        onRecover={vi.fn()}
        searchRef={{ current: null }}
        lostDemand={<LostDemandAction searchState={{ kind: 'idle' }} bridge={{ record }} />}
      />,
    );
    const button = screen.getByRole('button', { name: 'طلبه عميل ولم يتوفر' });
    expect(button.closest('.v5-sale-command-status')).not.toBeNull();
  });
});
