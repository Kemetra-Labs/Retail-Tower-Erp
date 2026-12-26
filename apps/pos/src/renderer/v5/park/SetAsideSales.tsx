import { useCallback, useEffect, useRef, useState, type JSX } from 'react';

import type { SetAsideSaleView } from '../../../shared/payments/types';
import { Icon } from '../../icons/Icon';
import { formatHumanMoney } from '../../ui/format/human-format';
import { Notice } from '../foundation/Notice';
import { callPark, type SetAsideBridge } from './park-bridge';
import { PARK_COPY, itemsLabel, parkedTime, uncertainTag } from './park-copy';

/**
 * RTV-116 (design 32 §5) — this cashier's sales whose card charge the till could not record, above
 * the ordinary parked list. «متابعة» opens the sale again, so the same charge can be recorded; it
 * is never offered for a new payment, and the amount is shown as unrecorded, never as paid.
 */

const METHOD_ICON = {
  card: 'card',
  mobile_wallet: 'wallet',
  instapay: 'transfer',
} as const;

export interface SetAsideSalesState {
  /** Null until read, or when the read failed. */
  readonly sales: readonly SetAsideSaleView[] | null;
  readonly notice: string | null;
  readonly opening: string | null;
  readonly open: (payment_attempt_id: string) => void;
}

export function useSetAsideSales(
  bridge: SetAsideBridge | null,
  onOpened: (cartId: string) => void,
): SetAsideSalesState {
  const [sales, setSales] = useState<readonly SetAsideSaleView[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const ticket = useRef(0);

  const reload = useCallback((): void => {
    if (bridge === null) return;
    ticket.current += 1;
    const mine = ticket.current;
    void callPark(() => bridge.listSetAside()).then((answer) => {
      if (mine !== ticket.current) return;
      setSales(answer.kind === 'ok' ? answer.sales : null);
      if (answer.kind !== 'ok') setNotice(PARK_COPY.cardListFailed);
    });
  }, [bridge]);
  useEffect(reload, [reload]);

  const open = (payment_attempt_id: string): void => {
    if (bridge === null || opening !== null) return;
    setNotice(null);
    setOpening(payment_attempt_id);
    void callPark(() => bridge.resumeSetAside({ payment_attempt_id })).then((answer) => {
      setOpening(null);
      if (answer.kind === 'ok') {
        onOpened(answer.cart_id);
        return;
      }
      const saleOpen =
        answer.kind === 'refused' && answer.reason === 'attempt_already_started_on_terminal';
      setNotice(saleOpen ? PARK_COPY.cardFinishCurrent : PARK_COPY.generic);
      reload();
    });
  };

  return { sales, notice, opening, open };
}

/** Nothing at all while there is no such sale and nothing to say. */
export function SetAsideSales({
  state,
}: Readonly<{ state: SetAsideSalesState }>): JSX.Element | null {
  const sales = state.sales ?? [];
  if (sales.length === 0 && state.notice === null) return null;
  const onlyCards = sales.every((sale) => sale.uncertain_method === undefined);
  return (
    <section
      className="v5-park-panel v5-park-panel--card"
      aria-labelledby="v5-park-card-heading"
      data-testid="set-aside-sales"
    >
      <div className="v5-park-panel__head">
        <h2 id="v5-park-card-heading">
          {onlyCards ? PARK_COPY.cardHeading : PARK_COPY.outsideHeading}
        </h2>
      </div>
      {state.notice !== null && (
        <div className="v5-park-panel__state">
          <Notice tone="warning">{state.notice}</Notice>
        </div>
      )}
      {sales.length > 0 && (
        <>
          <ul className="v5-park-list" aria-labelledby="v5-park-card-heading">
            {sales.map((sale) => (
              <SetAsideRow key={sale.payment_attempt_id} sale={sale} state={state} />
            ))}
          </ul>
          <p className="v5-park-panel__foot">
            {onlyCards ? PARK_COPY.cardFoot : PARK_COPY.outsideFoot}
          </p>
        </>
      )}
    </section>
  );
}

function SetAsideRow({
  sale,
  state,
}: Readonly<{ sale: SetAsideSaleView; state: SetAsideSalesState }>): JSX.Element {
  return (
    <li className="v5-park-row">
      <span className="v5-park-row__name">
        <span>{itemsLabel(sale.line_count)}</span>
        <span className="v5-park-row__meta">
          {`${PARK_COPY.parkedAt} `}
          <time className="v5-park-num" dateTime={sale.set_aside_at}>
            {parkedTime(sale.set_aside_at)}
          </time>
        </span>
      </span>
      <span className="v5-park-row__stale">
        <span className="v5-park-tag v5-park-tag--stale">
          <Icon name={METHOD_ICON[sale.uncertain_method ?? 'card']} />
          {`${uncertainTag(sale.uncertain_method)} `}
          <span className="v5-park-num">{formatHumanMoney(sale.uncertain_card_minor)}</span>
        </span>
      </span>
      <span className="v5-park-row__total v5-park-num" dir="ltr">
        {formatHumanMoney(sale.total_minor)}
      </span>
      <button
        type="button"
        className="v5-park-btn v5-btn"
        disabled={state.opening !== null}
        aria-busy={state.opening === sale.payment_attempt_id || undefined}
        onClick={() => {
          state.open(sale.payment_attempt_id);
        }}
      >
        {PARK_COPY.cardOpen}
      </button>
    </li>
  );
}
