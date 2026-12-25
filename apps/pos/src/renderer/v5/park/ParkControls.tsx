import { useCallback, useEffect, useRef, useState, type JSX } from 'react';

import type { CartParkBridgeAPI } from '../../../shared/cart/park-types';
import type { PaymentsListSetAsideResponse } from '../../../shared/payments/types';
import { Notice } from '../foundation/Notice';
import { Icon } from '../../icons/Icon';
import { callPark, type SetAsideBridge } from './park-bridge';
import { PARK_COPY } from './park-copy';
import { ParkDialog } from './ParkDialog';
import './park.css';

const NO_CARD_SALES: PaymentsListSetAsideResponse = { kind: 'ok', sales: [] };

/**
 * OD-4: the badge counts this cashier's own parked sales (`listParked`).
 * Unknown (not read yet, or refused) shows no number rather than a guess.
 * RTV-116: the sales set aside with an unrecorded card charge wait in the same list.
 */
export function useParkedCount(
  bridge: CartParkBridgeAPI | null,
  setAside: SetAsideBridge | null = null,
): {
  count: number | null;
  reload: () => void;
} {
  const [count, setCount] = useState<number | null>(null);
  const ticket = useRef(0);
  const reload = useCallback((): void => {
    if (bridge === null) return;
    ticket.current += 1;
    const mine = ticket.current;
    void Promise.all([
      callPark(() => bridge.listParked()),
      setAside === null ? NO_CARD_SALES : callPark(() => setAside.listSetAside()),
    ]).then(([parked, card]) => {
      if (mine !== ticket.current) return;
      const known = parked.kind === 'parked_sales' && card.kind === 'ok';
      setCount(known ? parked.items.length + card.sales.length : null);
    });
  }, [bridge, setAside]);
  useEffect(reload, [reload]);
  return { count, reload };
}

/** «عُلِّق البيع ‹الاسم›.» (M-H1); with no label the sentence simply ends. */
export function ParkedNotice({ label }: Readonly<{ label: string | null }>): JSX.Element {
  return (
    <div className="v5-park-sale-notice">
      <Notice tone="success">
        {PARK_COPY.parkedOk}
        {label !== null && (
          <>
            {' '}
            <bdi>{label}</bdi>
          </>
        )}
        .
      </Notice>
    </div>
  );
}

/** «المبيعات المعلّقة» + count: the visible way to the list (no F3, D-K1). */
export function ParkedSalesButton(
  props: Readonly<{ count: number | null; onOpen: () => void }>,
): JSX.Element {
  return (
    <button type="button" className="v5-park-btn v5-park-btn--quiet v5-btn" onClick={props.onOpen}>
      {PARK_COPY.parkedSales}
      {props.count !== null && (
        <span className="v5-park-badge v5-park-num">{String(props.count)}</span>
      )}
    </button>
  );
}

interface ParkActionProps {
  readonly bridge: CartParkBridgeAPI;
  readonly cartId: string | null;
  /** Only an editing cart with at least one line parks (K2); otherwise the button is disabled. */
  readonly enabled: boolean;
  readonly lineCount: number;
  readonly totalMinor: number;
  readonly onParked: (label: string | null) => void;
  readonly onShowParked: () => void;
  readonly onRefused: () => void;
}

/**
 * RT-445 — «تعليق البيع»: neutral, with its own pause glyph, never the
 * danger colour of «إلغاء البيع» (I-2). No key is bound (D-K1).
 */
export function ParkAction(props: Readonly<ParkActionProps>): JSX.Element {
  const [open, setOpen] = useState(false);
  const usable = props.enabled && props.cartId !== null;
  return (
    <>
      <button
        type="button"
        className="v5-park-btn v5-park-btn--park v5-btn"
        disabled={!usable}
        onClick={() => {
          setOpen(true);
        }}
      >
        <Icon name="park" />
        {PARK_COPY.parkAction}
      </button>
      {open && props.cartId !== null && (
        <ParkDialog
          bridge={props.bridge}
          cartId={props.cartId}
          lineCount={props.lineCount}
          totalMinor={props.totalMinor}
          onClose={() => {
            setOpen(false);
          }}
          onParked={(label) => {
            setOpen(false);
            props.onParked(label);
          }}
          onShowParked={() => {
            setOpen(false);
            props.onShowParked();
          }}
          onRefused={props.onRefused}
        />
      )}
    </>
  );
}
