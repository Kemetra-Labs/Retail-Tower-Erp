/** RTV-152 — several sales of the store share one number: the manager picks, nothing is guessed. */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';

import { ANY_TILL_COPY } from '../returns-messages.js';
import { fakeBridge, renderReturns, resetStores, SALE_NUMBER } from './returns-test-kit';

const MINE = '0190a000-0000-7000-8000-0000000000aa';
const OTHER = '0190a000-0000-7000-8000-0000000000bb';

const CHOICE = {
  kind: 'choose' as const,
  sales: [
    {
      saleRef: MINE,
      soldHere: true,
      terminalLabel: 'Till 1',
      soldAt: '2026-10-04T09:00:00.000Z',
      totalMinor: null,
    },
    {
      saleRef: OTHER,
      soldHere: false,
      terminalLabel: 'Till 2',
      soldAt: '2026-10-04T11:00:00.000Z',
      totalMinor: 6500,
    },
  ],
};

afterEach(() => {
  cleanup();
  resetStores();
});

describe('a number two tills share', () => {
  it('lists the sales and opens the picked one by its ref', async () => {
    const bridge = fakeBridge();
    bridge.lookup.mockResolvedValueOnce(CHOICE);
    const user = userEvent.setup();
    renderReturns({ bridge });
    await user.type(screen.getByRole('textbox'), SALE_NUMBER);
    await user.click(screen.getByRole('button', { name: 'بحث' }));

    const list = await screen.findByRole('list', { name: ANY_TILL_COPY.list });
    expect(list).toHaveTextContent(ANY_TILL_COPY.thisTill);

    await user.click(screen.getByRole('button', { name: /Till 2/ }));
    expect(bridge.lookup).toHaveBeenLastCalledWith({ saleNumber: SALE_NUMBER, saleRef: OTHER });
    await screen.findByRole('button', { name: 'احسب مبلغ الاسترداد' });
  });
});
