/** RTV-20 (spec 043 §7.3) — what the cashier and the manager see about the age of the prices. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
import {
  CLOCK_REPAIR_COPY,
  CLOCK_REPAIR_REFUSAL_COPY,
  PRICING_COPY,
  pricingNoticeText,
} from '../pricing-copy';
import { pricingRefreshAsked, usePricingStatusStore } from '../pricing-status-store';

const AT = '2026-12-24T10:00:00.000Z';
const status = (
  notice: PricingNotice | null,
  more: Partial<PricingStatus> = {},
): PricingStatus => ({
  notice,
  last_check_at: AT,
  checked: true,
  offline_mode: 'allow_cached',
  clock_state: 'anchored',
  clock_repair: null,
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
      await screen.findByText(new RegExp(pricingNoticeText(status(notice), notice)));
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

  it('names the clock, or the check before each sale, when that is the reason', () => {
    const general = pricingNoticeText(status('stale'), 'stale');
    expect(pricingNoticeText(status('stale', { clock_state: 'suspect' }), 'stale')).not.toBe(
      general,
    );
    const blocked = pricingNoticeText(status('blocked'), 'blocked');
    const online = status('blocked', { offline_mode: 'online_only' });
    expect(pricingNoticeText(online, 'blocked')).not.toBe(blocked);
  });

  it('is read again after a refresh, at once and when its check has had time to end', async () => {
    vi.useFakeTimers();
    answer(status('stale'));
    render(<PricingBanner />);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    pricingStatus.mockClear();
    act(() => {
      pricingRefreshAsked();
    });
    expect(pricingStatus).toHaveBeenCalledTimes(1);
    answer(status(null));
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(banner()).toBeNull();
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
    expect(panel).toHaveTextContent(pricingNoticeText(status('paused'), 'paused'));
  });

  it('say so when there is no list, and show no panel for catalogue prices', () => {
    const { rerender } = render(
      <PricingPanel
        status={status(null, { applied: null, last_check_at: null, checked: false })}
      />,
    );
    const panel = screen.getByTestId('diagnostics-pricing');
    expect(panel).toHaveTextContent(PRICING_COPY.none);
    expect(panel).toHaveTextContent(PRICING_COPY.never);
    expect(panel).toHaveTextContent(PRICING_COPY.current);
    rerender(<PricingPanel status={status('stale', { last_check_at: null })} />);
    expect(panel).toHaveTextContent(PRICING_COPY.unknown);
    rerender(<PricingPanel status={null} />);
    expect(screen.queryByTestId('diagnostics-pricing')).toBeNull();
  });
});

describe('the clock repair', () => {
  const TIMES = { till_at: '2027-12-24T12:00:00.000Z', server_at: '2026-12-24T12:00:00.000Z' };
  const repairPriceClock = vi.fn();
  const press = (name: string): void => {
    fireEvent.click(screen.getByRole('button', { name }));
  };
  beforeEach(() => {
    repairPriceClock.mockReset();
    (window as unknown as { api?: unknown }).api = {
      catalogue: { pricingStatus, repairPriceClock },
    };
  });

  it('is offered only while the server time is refused', () => {
    render(<PricingPanel status={status('stale')} />);
    expect(screen.queryByTestId('diagnostics-clock-repair')).toBeNull();
  });

  it('closes a dialog left open too long instead of sending its old times', () => {
    render(<PricingPanel status={status('stale', { clock_repair: TIMES })} />);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
    press(CLOCK_REPAIR_COPY.open);
    clock.mockReturnValue(10 * 60 * 1_000 + 1);
    press(CLOCK_REPAIR_COPY.confirm);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(repairPriceClock).not.toHaveBeenCalled();
    clock.mockRestore();
  });

  it('asks first, says why it did nothing, and says when it is done', async () => {
    const { rerender, container } = render(
      <PricingPanel status={status('stale', { clock_repair: TIMES })} />,
    );
    await expectNoAxeViolations(container);
    screen.getByRole('button', { name: CLOCK_REPAIR_COPY.open }).focus();
    press(CLOCK_REPAIR_COPY.open);
    press(CLOCK_REPAIR_COPY.cancel);
    expect(screen.getByRole('button', { name: CLOCK_REPAIR_COPY.open })).toHaveFocus();
    press(CLOCK_REPAIR_COPY.open);
    expect(repairPriceClock).not.toHaveBeenCalled();
    const shown = Array.from(screen.getByRole('dialog').querySelectorAll('time'));
    expect(shown.map((time) => time.dateTime)).toEqual([TIMES.till_at, TIMES.server_at]);

    repairPriceClock.mockResolvedValueOnce({ kind: 'refused', reason: 'not_confirmed' });
    press(CLOCK_REPAIR_COPY.confirm);
    await screen.findByText(CLOCK_REPAIR_REFUSAL_COPY.not_confirmed);
    repairPriceClock.mockRejectedValueOnce(new Error('gone'));
    press(CLOCK_REPAIR_COPY.confirm);
    await screen.findByText(CLOCK_REPAIR_REFUSAL_COPY.failed);

    repairPriceClock.mockResolvedValueOnce({ kind: 'ok' });
    press(CLOCK_REPAIR_COPY.confirm);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    // At once, before the status is read again, and with the focus the dialog had.
    expect(screen.queryByTestId('diagnostics-clock-repair')).toBeNull();
    expect(screen.getByText(CLOCK_REPAIR_COPY.done).closest('[tabindex="-1"]')).toHaveFocus();
    expect(repairPriceClock).toHaveBeenLastCalledWith(TIMES);
    rerender(<PricingPanel status={status(null)} />);
    expect(screen.getByText(CLOCK_REPAIR_COPY.done)).toBeInTheDocument();
    // The status from before the repair is not a new refusal; another till time is one.
    rerender(<PricingPanel status={status('stale', { clock_repair: TIMES })} />);
    expect(screen.getByText(CLOCK_REPAIR_COPY.done)).toBeInTheDocument();
    const again = { ...TIMES, till_at: '2028-01-01T00:00:00.000Z' };
    rerender(<PricingPanel status={status('stale', { clock_repair: again })} />);
    expect(screen.queryByText(CLOCK_REPAIR_COPY.done)).toBeNull();
    expect(screen.getByTestId('diagnostics-clock-repair')).toBeInTheDocument();
    rerender(<PricingPanel status={status(null)} />);
    expect(screen.queryByText(CLOCK_REPAIR_COPY.done)).toBeNull();
  });
});
