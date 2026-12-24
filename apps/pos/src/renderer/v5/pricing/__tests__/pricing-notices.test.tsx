/** RTV-20 (spec 043 §7.3) — what the cashier and the manager see about the age of the prices. */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PricingNotice, PricingStatus } from '../../../../shared/catalogue/pricing-status';
import type { ReceiptsBridgeAPI } from '../../../../shared/bridge-api';
import { useTerminalStatusStore } from '../../../terminal-status/terminal-status-store';
import { snap } from '../../../terminal-status/__tests__/__helpers__/snapshot';
import { expectNoAxeViolations } from '../../../test-utils/axe-config';
import { formatHumanDateTime } from '../../../ui/format/human-format';
import { PricingPanel } from '../../manager/diagnostics/DiagnosticsPanels';
import { ReceiptPreview } from '../../manager/sales/ReceiptPreview';
import { PricingBanner } from '../PricingNotices';
import { PRICING_COPY, PRICING_NOTICE_COPY } from '../pricing-copy';
import { usePricingStatusStore } from '../pricing-status-store';

const AT = '2026-12-24T10:00:00.000Z';
const status = (
  notice: PricingNotice | null,
  more: Partial<PricingStatus> = {},
): PricingStatus => ({
  notice,
  last_check_at: AT,
  offline_mode: 'allow_cached',
  clock_state: 'anchored',
  applied: { revision: 3, epoch: 1 },
  failure: null,
  ...more,
});

const pricingStatus = vi.fn();
const answer = (value: PricingStatus | null): void => {
  pricingStatus.mockResolvedValue({ kind: 'ok', status: value });
};
const banner = (): HTMLElement | null => screen.queryByTestId('v5-pricing-banner');

beforeEach(() => {
  pricingStatus.mockReset();
  (window as unknown as { api?: unknown }).api = { catalogue: { pricingStatus } };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  usePricingStatusStore.setState({ status: null });
  useTerminalStatusStore.setState({ snapshot: null });
  delete (window as unknown as { api?: unknown }).api;
});

describe('the banner', () => {
  it.each(['blocked', 'stale', 'paused', 'ageing'] as const)(
    'says %s, with the last check, and cannot be dismissed',
    async (notice) => {
      answer(status(notice));
      const { container } = render(<PricingBanner />);
      await screen.findByText(new RegExp(PRICING_NOTICE_COPY[notice]));
      expect(banner()).toHaveTextContent(formatHumanDateTime(AT) ?? AT);
      expect(screen.queryByRole('button')).toBeNull();
      await expectNoAxeViolations(container);
    },
  );

  it('says nothing about a time that is not known', async () => {
    answer(status('blocked', { last_check_at: null }));
    render(<PricingBanner />);
    await waitFor(() => {
      expect(banner()).toBeInTheDocument();
    });
    expect(banner()).not.toHaveTextContent(PRICING_COPY.lastCheck);
  });

  it('shows nothing for current prices, or prices from the catalogue', async () => {
    for (const value of [status(null), null]) {
      answer(value);
      render(<PricingBanner />);
      await act(async () => Promise.resolve());
      expect(banner()).toBeNull();
      cleanup();
    }
  });

  it('comes and goes on its own, keeps the last answer when a read fails, and stops with the frame', async () => {
    vi.useFakeTimers();
    answer(status(null));
    render(<PricingBanner />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    answer(status('stale'));
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(banner()).toBeInTheDocument();
    pricingStatus.mockRejectedValue(new Error('gone'));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    pricingStatus.mockResolvedValue({ kind: 'refused', reason: 'no_session' });
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(banner()).toBeInTheDocument();
    answer(status(null));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(banner()).toBeNull();
    cleanup();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is read again when the connection changes', async () => {
    answer(status(null));
    render(<PricingBanner />);
    await act(async () => Promise.resolve());
    answer(status('paused'));
    await act(async () => {
      useTerminalStatusStore.setState({ snapshot: snap('offline') });
      await Promise.resolve();
    });
    expect(banner()).toBeInTheDocument();
  });
});

describe('the receipt preview', () => {
  const preview = (): void => {
    const bridge = { preview: () => new Promise(() => undefined) } as unknown as ReceiptsBridgeAPI;
    render(<ReceiptPreview saleId="s" saleNumber="1" onClose={vi.fn()} _testBridge={bridge} />);
  };

  it.each([
    ['stale', true],
    ['blocked', true],
    ['ageing', false],
    [null, false],
  ] as const)('with prices that are %s: notice %s', (notice, shown) => {
    usePricingStatusStore.setState({ status: status(notice) });
    preview();
    expect(screen.queryByTestId('v5-receipt-pricing-notice') !== null).toBe(shown);
  });
});

describe('the diagnostics', () => {
  it('show the list, its last check, the setting, the clock and the last failure', () => {
    render(
      <PricingPanel
        status={status('paused', {
          clock_state: 'unverified',
          failure: { revision: 4, code: 'hash_mismatch' },
        })}
      />,
    );
    const panel = screen.getByTestId('diagnostics-pricing');
    expect(panel).toHaveTextContent('3 / 1');
    expect(panel).toHaveTextContent('4 · hash_mismatch');
    expect(panel).toHaveTextContent(PRICING_NOTICE_COPY.paused);
  });

  it('say so when there is no list, and show no panel for catalogue prices', () => {
    const { rerender } = render(
      <PricingPanel status={status(null, { applied: null, last_check_at: null })} />,
    );
    const panel = screen.getByTestId('diagnostics-pricing');
    expect(panel).toHaveTextContent(PRICING_COPY.none);
    expect(panel).toHaveTextContent(PRICING_COPY.never);
    expect(panel).toHaveTextContent(PRICING_COPY.current);
    rerender(<PricingPanel status={null} />);
    expect(screen.queryByTestId('diagnostics-pricing')).toBeNull();
  });
});
