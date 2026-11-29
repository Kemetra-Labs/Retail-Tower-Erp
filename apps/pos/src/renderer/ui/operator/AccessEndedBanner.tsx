import { useEffect, useState, type JSX } from 'react';

import type { OperatorBridgeAPI } from '../../../shared/bridge-api.js';
import { Banner } from '../../v5/foundation/Banner';
import { SHIFT_CLOSED_COPY } from './ShiftClosedBanner';
import { ACCESS_ENDED_MESSAGE } from './messages';

type NoticeBridge = Pick<OperatorBridgeAPI, 'getAccessEndedNotice' | 'dismissAccessEndedNotice'> &
  Partial<Pick<OperatorBridgeAPI, 'onSessionStateChanged'>>;

/**
 * RT-1622 (owner decision 2) — on operator selection, the notice that main
 * ended a cashier's session because that cashier's access at this store ended:
 * «انتهت صلاحية دخولك على هذا الفرع. راجع المدير.», with the same «إخفاء»
 * dismiss as the shift-closed notice. Read on mount and again whenever a
 * session ends (the notice can be raised while operator selection is already
 * mounted, e.g. a locked session ended behind it); nothing when none is
 * pending, the read fails, or the bridge lacks the call. Dismissing hides it at
 * once and tells main (a failed dismiss still hides it here).
 */
export function AccessEndedBanner({
  operator,
}: Readonly<{ operator: NoticeBridge }>): JSX.Element | null {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Reads can overlap (mount, then an `ended` event): only the newest answer applies, so a late answer to an
    // older read never overwrites a newer one.
    let latest = 0;
    const read = (): void => {
      const mine = ++latest;
      operator
        .getAccessEndedNotice?.()
        .then((notice) => {
          if (!cancelled && mine === latest) setShown(notice?.kind === 'access_ended');
        })
        .catch(() => undefined);
    };
    read();
    const unsubscribe = operator.onSessionStateChanged?.((event) => {
      if (event.state === 'ended') read();
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [operator]);

  if (!shown) return null;
  const dismiss = (): void => {
    setShown(false);
    void operator.dismissAccessEndedNotice?.().catch(() => undefined);
  };
  return (
    <Banner
      tone="warning"
      testId="access-ended-banner"
      actions={
        <button
          type="button"
          className="v5-btn"
          data-testid="access-ended-banner-dismiss"
          onClick={dismiss}
        >
          {SHIFT_CLOSED_COPY.dismiss}
        </button>
      }
    >
      <p>{ACCESS_ENDED_MESSAGE}</p>
    </Banner>
  );
}
