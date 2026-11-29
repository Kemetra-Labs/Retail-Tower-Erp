import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AccessEndedNoticeView } from '../../../../shared/bridge-api';
import { AccessEndedBanner } from '../AccessEndedBanner';
import { ACCESS_ENDED_MESSAGE } from '../messages';

/** RT-1622 (owner decision 2) — the operator-selection «access ended» notice. */
describe('AccessEndedBanner', () => {
  afterEach(cleanup);

  it('shows the approved sentence with «إخفاء» while main holds a notice', async () => {
    render(
      <AccessEndedBanner
        operator={{ getAccessEndedNotice: () => Promise.resolve({ kind: 'access_ended' }) }}
      />,
    );
    const banner = await screen.findByTestId('access-ended-banner');
    expect(banner.textContent).toContain(ACCESS_ENDED_MESSAGE);
    expect(screen.getByTestId('access-ended-banner-dismiss').textContent).toBe('إخفاء');
  });

  it('reads again when a session ends, so a notice raised while it was mounted still shows (review)', async () => {
    let notice: AccessEndedNoticeView | null = null;
    let emit: (event: { state: 'active' | 'locked' | 'ended' }) => void = () => undefined;
    const unsubscribe = vi.fn();
    const { unmount } = render(
      <AccessEndedBanner
        operator={{
          getAccessEndedNotice: () => Promise.resolve(notice),
          onSessionStateChanged: (cb) => {
            emit = cb;
            return unsubscribe;
          },
        }}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('access-ended-banner')).toBeNull();
    notice = { kind: 'access_ended' };
    await act(async () => {
      emit({ state: 'locked' }); // only an end re-reads
      await Promise.resolve();
    });
    expect(screen.queryByTestId('access-ended-banner')).toBeNull();
    await act(async () => {
      emit({ state: 'ended' });
      await Promise.resolve();
    });
    expect(await screen.findByTestId('access-ended-banner')).toBeTruthy();
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('applies only the newest read: a late empty answer from an older read never hides a pending notice (review)', async () => {
    const pending: Array<(v: AccessEndedNoticeView | null) => void> = [];
    let emit: (event: { state: 'active' | 'locked' | 'ended' }) => void = () => undefined;
    render(
      <AccessEndedBanner
        operator={{
          getAccessEndedNotice: () =>
            new Promise<AccessEndedNoticeView | null>((resolve) => {
              pending.push(resolve);
            }),
          onSessionStateChanged: (cb) => {
            emit = cb;
            return () => undefined;
          },
        }}
      />,
    );
    await act(async () => {
      emit({ state: 'ended' });
      await Promise.resolve();
    });
    expect(pending).toHaveLength(2);
    await act(async () => {
      pending[1]?.({ kind: 'access_ended' }); // the newer read answers first
      await Promise.resolve();
    });
    await act(async () => {
      pending[0]?.(null); // the mount read answers late, with nothing
      await Promise.resolve();
    });
    expect(screen.getByTestId('access-ended-banner')).toBeTruthy();
  });

  it('a read still in flight when the cashier dismisses never brings the banner back (review)', async () => {
    const pending: Array<(v: AccessEndedNoticeView | null) => void> = [];
    let emit: (event: { state: 'active' | 'locked' | 'ended' }) => void = () => undefined;
    render(
      <AccessEndedBanner
        operator={{
          getAccessEndedNotice: () =>
            new Promise<AccessEndedNoticeView | null>((resolve) => {
              pending.push(resolve);
            }),
          onSessionStateChanged: (cb) => {
            emit = cb;
            return () => undefined;
          },
        }}
      />,
    );
    await act(async () => {
      pending[0]?.({ kind: 'access_ended' });
      await Promise.resolve();
    });
    await act(async () => {
      emit({ state: 'ended' }); // a second read starts
      await Promise.resolve();
    });
    fireEvent.click(screen.getByTestId('access-ended-banner-dismiss'));
    await act(async () => {
      pending[1]?.({ kind: 'access_ended' }); // computed before main saw the dismiss
      await Promise.resolve();
    });
    expect(screen.queryByTestId('access-ended-banner')).toBeNull();
  });

  it('a bridge without a dismiss call still hides it here', async () => {
    render(
      <AccessEndedBanner
        operator={{ getAccessEndedNotice: () => Promise.resolve({ kind: 'access_ended' }) }}
      />,
    );
    fireEvent.click(await screen.findByTestId('access-ended-banner-dismiss'));
    expect(screen.queryByTestId('access-ended-banner')).toBeNull();
  });

  it('an answer that lands after unmount changes nothing', async () => {
    let settle: (v: AccessEndedNoticeView | null) => void = () => undefined;
    const get = vi.fn(
      () =>
        new Promise<AccessEndedNoticeView | null>((resolve) => {
          settle = resolve;
        }),
    );
    const { unmount } = render(<AccessEndedBanner operator={{ getAccessEndedNotice: get }} />);
    unmount();
    await act(async () => {
      settle({ kind: 'access_ended' });
      await Promise.resolve();
    });
    expect(screen.queryByTestId('access-ended-banner')).toBeNull();
  });

  it('a failing read renders nothing; a failing dismiss still hides it', async () => {
    render(
      <AccessEndedBanner
        operator={{ getAccessEndedNotice: () => Promise.reject(new Error('ipc')) }}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('access-ended-banner')).toBeNull();
    cleanup();
    const dismiss = vi.fn(() => Promise.reject(new Error('ipc')));
    render(
      <AccessEndedBanner
        operator={{
          getAccessEndedNotice: () => Promise.resolve({ kind: 'access_ended' }),
          dismissAccessEndedNotice: dismiss,
        }}
      />,
    );
    fireEvent.click(await screen.findByTestId('access-ended-banner-dismiss'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(dismiss).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('access-ended-banner')).toBeNull();
  });

  it('null, or no read call at all, renders nothing', async () => {
    render(<AccessEndedBanner operator={{ getAccessEndedNotice: () => Promise.resolve(null) }} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('access-ended-banner')).toBeNull();
    cleanup();
    render(<AccessEndedBanner operator={{}} />);
    expect(screen.queryByTestId('access-ended-banner')).toBeNull();
  });
});
