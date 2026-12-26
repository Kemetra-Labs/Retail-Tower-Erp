import type { JSX } from 'react';

import type { SaleChoiceView } from '../../shared/returns/types.js';
import { Notice } from '../v5/foundation/Notice';
import type { SaleChoice } from './return-flow-state.js';
import { formatReturnMoney, formatReturnTime } from './returns-format.js';
import { ANY_TILL_COPY as COPY } from './returns-messages.js';
import '../v5/foundation/ledger.css';
import '../sale-lookup/sale-lookup.css';

/**
 * RTV-152 — the sales of the store that share one sale number. Nothing is picked for the
 * manager: the till, the time and the total are what they match against the receipt.
 */
export interface SaleChoiceListProps {
  readonly choice: SaleChoice;
  readonly disabled: boolean;
  readonly onPick: (saleRef: string) => void;
}

function tillLabel(sale: SaleChoiceView): string {
  if (sale.soldHere) return COPY.thisTill;
  return sale.terminalLabel ?? COPY.otherTill;
}

export function SaleChoiceList({ choice, disabled, onPick }: SaleChoiceListProps): JSX.Element {
  return (
    <>
      <Notice tone="warning">{COPY.choose}</Notice>
      <ul className="v5-recent-rows" aria-label={COPY.list}>
        {choice.sales.map((sale) => (
          <li key={sale.saleRef}>
            <button
              type="button"
              className="v5-ledger-row v5-recent-row"
              disabled={disabled}
              onClick={() => {
                onPick(sale.saleRef);
              }}
            >
              <span className="v5-recent-row__lead">
                <bdi className="v5-recent-row__short">{tillLabel(sale)}</bdi>
                <span className="v5-recent-row__time">{formatReturnTime(sale.soldAt)}</span>
              </span>
              {sale.totalMinor !== null && (
                <bdi dir="ltr" className="v5-ledger-row__amount v5-recent-row__amount">
                  {formatReturnMoney(sale.totalMinor, 'EGP')}
                </bdi>
              )}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
