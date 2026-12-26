import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react';

import type { PaymentIntentEnvelope } from '../../../shared/cart/handoff-envelope';
import type { ExternalMethod, TenderType } from '../../../shared/payments/types';
import { Icon } from '../../icons/Icon';
import type { IconName } from '../../icons/registry';

/**
 * RT-243 W1-C (freeze 15 §4 `TenderPicker`, 06) — the payment method tiles.
 *
 * Replaces the v3.5 `TenderSelection` and its `.method-card` blocks; selection
 * state stays with `PaymentSurface`. Three tiles, in this order and no others
 * (08 I-11): cash, the external card terminal, and the internal voucher. The
 * voucher is pilot-excluded (RT-10 D2): unless `voucherEnabled`, its tile keeps
 * its slot, disabled, with the reason «غير متاحة حاليًا» as text, sunken rather
 * than faded (RT-103). A disabled tile is not in the tab order.
 *
 * RT-700 (P-26-1, OD-26-1 option A): card is out of the pilot (RT-536 D4).
 * Unless `cardEnabled`, the card tile is not rendered at all; main refuses a
 * card `tender.apply` on its own read of the same flag. With it on, the three
 * tiles above are drawn unchanged.
 *
 * A radiogroup of buttons, as before: the method is chosen by activating a tile
 * (Enter / Space / click); arrow keys are not bound (freeze 15 §3.5 keeps wave 1
 * keyless). The selected tile carries a check glyph and `aria-checked`, so the
 * state is never colour alone (forced colours included).
 *
 * RTV-170: a mobile wallet and an InstaPay tile follow the card one, each on its own switch and
 * not rendered while it is off.
 *
 * SECURITY: no card data, voucher code or balance crosses this component.
 */

export type TenderKind = TenderType | ExternalMethod;

export interface TenderPickerProps {
  envelope: Readonly<PaymentIntentEnvelope> | null;
  onTenderSelect: (tender: TenderKind) => void;
  /** The selected tender, or null while none is chosen. */
  selectedTender?: TenderKind | null;
  /** RT-103: whether the voucher may be chosen. Fail-closed default (pilot rule). */
  voucherEnabled?: boolean;
  /** RT-700: whether the card tile is rendered. Fail-closed default (pilot rule). */
  cardEnabled?: boolean;
  /** RTV-170: whether each tile is rendered. Fail-closed defaults. */
  walletEnabled?: boolean;
  instapayEnabled?: boolean;
  /** RTV-84: an outside payment is unresolved, so every method but its own is closed. */
  onlyTender?: TenderKind | null;
  /** RT-761: lets the owner swallow a held or doubled Enter/Space on a tile right after arrival. */
  onTileKeyDown?: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
}

interface Tile {
  readonly kind: TenderKind;
  readonly testId: string;
  readonly label: string;
  readonly detail: string;
  readonly icon: IconName;
}

const CASH: Tile = {
  kind: 'cash',
  testId: 'tender-cash',
  label: 'نقدي',
  detail: 'العملات الورقية والمعدنية',
  icon: 'cash',
};

const CARD: Tile = {
  kind: 'external_card_terminal',
  testId: 'tender-external-card',
  label: 'بطاقة',
  detail: 'جهاز الشبكة الخارجي',
  icon: 'card',
};

const WALLET: Tile = {
  kind: 'mobile_wallet',
  testId: 'tender-mobile-wallet',
  label: 'محفظة إلكترونية',
  detail: 'تحويل من محفظة العميل',
  icon: 'wallet',
};

const INSTAPAY: Tile = {
  kind: 'instapay',
  testId: 'tender-instapay',
  label: 'إنستاباي',
  detail: 'تحويل لحظي',
  icon: 'transfer',
};

/** The reason a closed tile shows as text, never by fading alone (RT-103). */
const UNAVAILABLE_DETAIL = 'غير متاحة حاليًا';

const VOUCHER: Tile = {
  kind: 'internal_voucher',
  testId: 'tender-voucher',
  label: 'قسيمة',
  detail: 'قسيمة داخلية',
  icon: 'voucher',
};

export function TenderPicker({
  envelope,
  onTenderSelect,
  selectedTender = null,
  voucherEnabled = false,
  cardEnabled = false,
  walletEnabled = false,
  instapayEnabled = false,
  onlyTender = null,
  onTileKeyDown,
}: Readonly<TenderPickerProps>): JSX.Element | null {
  // Route guard: no envelope, nothing to pay.
  if (envelope === null) return null;

  const tiles: readonly Tile[] = [
    CASH,
    ...(cardEnabled ? [CARD] : []),
    ...(walletEnabled ? [WALLET] : []),
    ...(instapayEnabled ? [INSTAPAY] : []),
    VOUCHER,
  ];

  return (
    <section
      className="v5-tender-picker"
      data-testid="tender-selection"
      aria-labelledby="v5-tender-picker-title"
    >
      <h2 className="v5-checkout-heading" id="v5-tender-picker-title">
        طريقة الدفع
      </h2>
      <div className="v5-tender-picker__tiles" role="radiogroup" aria-label="طريقة الدفع">
        {tiles.map((tile) => {
          const selected = selectedTender === tile.kind;
          const closedForOther = onlyTender !== null && tile.kind !== onlyTender;
          const unavailable =
            closedForOther || (tile.kind === 'internal_voucher' && !voucherEnabled);
          const detail = unavailable ? UNAVAILABLE_DETAIL : tile.detail;
          return (
            <button
              key={tile.kind}
              type="button"
              role="radio"
              className="v5-tender-tile"
              data-testid={tile.testId}
              aria-checked={selected ? 'true' : 'false'}
              aria-label={unavailable ? `${tile.label} — ${detail}` : tile.label}
              disabled={unavailable}
              aria-disabled={unavailable ? 'true' : undefined}
              onKeyDown={onTileKeyDown}
              onClick={() => {
                if (!unavailable) onTenderSelect(tile.kind);
              }}
            >
              <span className="v5-tender-tile__head">
                <span className="v5-tender-tile__icon" aria-hidden="true">
                  <Icon name={tile.icon} />
                </span>
                {selected && (
                  <span className="v5-tender-tile__check" aria-hidden="true">
                    <Icon name="confirm" size="sm" />
                  </span>
                )}
              </span>
              <span className="v5-tender-tile__label">{tile.label}</span>
              <small className="v5-tender-tile__detail">{detail}</small>
            </button>
          );
        })}
      </div>
    </section>
  );
}
