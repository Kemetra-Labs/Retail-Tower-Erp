/**
 * RT-1836 — «طلبه عميل ولم يتوفر» on the real Sale screen: an unknown scan shows the usual notice and is
 * offered pre-filled; recording it changes nothing in the cart (no cart call, the line and total stay), and
 * the next scan still adds as usual.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

import { useCartStore } from '../../stores/cart-store';
import { useCatalogueSearchStore } from '../../stores/catalogueSearchStore';
import { useFeatureFlagsStore } from '../../stores/feature-flags-store';
import { useOperatorSessionStore } from '../../stores/operator-session-store';
import { usePaymentStore } from '../../stores/payment-store';
import { useLostDemandScanStore } from '../sale/lost-demand/lost-demand-store';
import {
  addLineByScan,
  makeBridges,
  PANADOL,
  saleWithLines,
} from './__helpers__/live-sale-harness';

const record = vi.fn(() => Promise.resolve({ kind: 'recorded' }));

beforeEach(() => {
  record.mockClear();
  (window as unknown as { api: unknown }).api = { lostDemand: { record } };
  useLostDemandScanStore.getState().clear();
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { api?: unknown }).api;
  useCartStore.getState().reset();
  useCatalogueSearchStore.getState().reset();
  useFeatureFlagsStore.getState().reset();
  useOperatorSessionStore.getState().reset();
  usePaymentStore.getState().reset();
});

describe('RT-1836 — lost demand on the Sale screen', () => {
  it('records an unknown scan without touching the cart; the next scan still adds', async () => {
    const bridges = makeBridges();
    const user = await saleWithLines(bridges);
    const linesBefore = document.querySelectorAll('.v5-sale-cart-line').length;
    expect(linesBefore).toBe(1);
    bridges.lookupBarcode
      .mockReset()
      .mockResolvedValueOnce({ kind: 'not_found' })
      .mockResolvedValue({ kind: 'one', product: PANADOL });

    await user.type(
      screen.getByRole('textbox', { name: 'حقل التقاط مسح الباركود' }),
      '9990001112223{Enter}',
    );
    await waitFor(() => {
      expect(useLostDemandScanStore.getState().lastUnknownBarcode).toBe('9990001112223');
    });

    const addsBefore = bridges.add.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'طلبه عميل ولم يتوفر' }));
    const panel = screen.getByRole('region', { name: 'تسجيل صنف طلبه عميل ولم يتوفر' });
    expect(within(panel).getByRole('radio', { name: /9990001112223/ })).toBeChecked();
    await user.click(within(panel).getByRole('radio', { name: 'نفد من المخزون' }));
    await user.click(within(panel).getByRole('button', { name: 'تسجيل' }));

    expect(record).toHaveBeenCalledWith({
      item_kind: 'barcode',
      barcode: '9990001112223',
      reason: 'out_of_stock',
      quantity: 1,
    });
    expect(await screen.findByText('تم التسجيل')).toBeInTheDocument();
    expect(bridges.add.mock.calls.length).toBe(addsBefore);
    expect(bridges.update).not.toHaveBeenCalled();
    expect(bridges.remove).not.toHaveBeenCalled();
    expect(bridges.voidCart).not.toHaveBeenCalled();
    expect(document.querySelectorAll('.v5-sale-cart-line')).toHaveLength(linesBefore);
    // Focus is back on the scan owner, and the next scan still adds.
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole('textbox', { name: 'حقل التقاط مسح الباركود' }),
      );
    });
    await addLineByScan(user);
    expect(document.querySelectorAll('.v5-sale-cart-line')).toHaveLength(linesBefore + 1);
  });
});
