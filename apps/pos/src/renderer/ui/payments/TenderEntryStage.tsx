import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react';

import { usePaymentStore, type UnrecordedCardCharge } from '../../stores/payment-store.js';
import { TenderPicker, type TenderKind } from '../../v5/checkout/TenderPicker.js';
import type { PaymentIntentEnvelope } from '../../../shared/cart/handoff-envelope.js';
import type { ExternalMethod } from '../../../shared/payments/types.js';
import type { TenderApplyRequest, TenderBridgeAPI } from '../../../shared/bridge-api.js';
import { CashEntry } from './CashEntry.js';
import { ExternalCardTerminalEntry } from './ExternalCardTerminalEntry.js';
import { kindOfMethod, methodOfKind } from './outside-copy.js';
import { VoucherEntry } from './VoucherEntry.js';
import { ZeroDueTender } from './checkout-parts.js';

/**
 * RT-1226 — the tender stage of PaymentSurface: the method tiles (or, at 0 due,
 * why none is needed) and the entry for the chosen tender. Moved out of the
 * surface body unchanged; it holds no state of its own. It does write the
 * RT-256 card facts to the payment store around a card apply, as the body did:
 * a later cancel's M-P7 confirm and the M-P13 void notice depend on them.
 */
export interface TenderEntryStageProps {
  readonly envelope: Readonly<PaymentIntentEnvelope>;
  readonly zeroDue: boolean;
  readonly selectedTender: TenderKind | null;
  readonly voucherEnabled: boolean;
  readonly cardEnabled: boolean;
  /** RTV-170 */
  readonly walletEnabled: boolean;
  readonly instapayEnabled: boolean;
  readonly onTileKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  readonly onTenderSelect: (tender: TenderKind) => void;
  /** S3d mode: an entry for the selected tender is open (bridge wired, attempt started). */
  readonly entryOpen: boolean;
  readonly remainingBalanceMinor: number;
  readonly paymentAttemptId: string | null;
  readonly sendTenderApply: (req: TenderApplyRequest) => ReturnType<TenderBridgeAPI['apply']>;
  readonly onDraftChange: (draftMinor: number | null) => void;
  /** An apply succeeded in main (or main holds tender this screen has not seen): read it. */
  readonly onLineApplied: () => void;
  /** RTV-84 — what a card may be charged with nothing recorded for this sale, or null. */
  readonly unrecorded: UnrecordedCardCharge | null;
  /** RTV-84 — main refused a card apply of this amount, or its answer was lost: read main. */
  readonly onCardNotConfirmed: (amountMinor: number, method?: ExternalMethod) => void;
  readonly onOpenShift: (() => void) | undefined;
}

/** The selected tile is an outside payment whose switch is on (or which main already holds). */
function outsideOpen(props: Readonly<TenderEntryStageProps>): boolean {
  if (props.selectedTender === 'external_card_terminal') return props.cardEnabled;
  if (props.selectedTender === 'mobile_wallet') return props.walletEnabled;
  return props.selectedTender === 'instapay' && props.instapayEnabled;
}

function TenderEntry(
  props: Readonly<TenderEntryStageProps & { paymentAttemptId: string }>,
): JSX.Element {
  const {
    selectedTender,
    remainingBalanceMinor,
    paymentAttemptId,
    sendTenderApply,
    onLineApplied,
  } = props;
  const method = methodOfKind(selectedTender);
  return (
    <div className="v5-checkout__entry" data-testid="payment-surface-entry">
      {selectedTender === 'cash' && (
        <CashEntry
          remainingBalanceMinor={remainingBalanceMinor}
          paymentAttemptId={paymentAttemptId}
          tenderApply={sendTenderApply}
          onDraftChange={props.onDraftChange}
          onApplied={onLineApplied}
          // RT-339: main holds tender this screen has not seen; read it.
          onNothingOwed={onLineApplied}
          onOpenShift={props.onOpenShift}
        />
      )}
      {outsideOpen(props) && (
        <ExternalCardTerminalEntry
          // A reference typed for one method is never kept for another.
          key={selectedTender}
          {...(method === undefined ? {} : { method })}
          remainingBalanceMinor={remainingBalanceMinor}
          paymentAttemptId={paymentAttemptId}
          unrecordedMinor={props.unrecorded?.amountMinor ?? null}
          unrecordedHeld={props.unrecorded?.heldByMain === true}
          onNotConfirmed={(amountMinor) => {
            props.onCardNotConfirmed(amountMinor, method);
          }}
          tenderApply={(req) => {
            // Recorded before the call: if main commits but the
            // response is lost, a later cancel still warns (RT-256).
            usePaymentStore.getState().recordCardApplyAttempted(method);
            return sendTenderApply(req);
          }}
          onApplied={(response) => {
            usePaymentStore.getState().recordCardApplied(response.tender_line_id);
            onLineApplied();
          }}
        />
      )}
      {selectedTender === 'internal_voucher' && props.voucherEnabled && (
        <VoucherEntry
          remainingBalanceMinor={remainingBalanceMinor}
          paymentAttemptId={paymentAttemptId}
          tenderApply={sendTenderApply}
          onApplied={onLineApplied}
        />
      )}
    </div>
  );
}

export function TenderEntryStage(props: Readonly<TenderEntryStageProps>): JSX.Element {
  return (
    <div className="v5-checkout__tender">
      {props.zeroDue ? (
        <ZeroDueTender />
      ) : (
        <TenderPicker
          envelope={props.envelope}
          selectedTender={props.selectedTender}
          voucherEnabled={props.voucherEnabled}
          cardEnabled={props.cardEnabled}
          walletEnabled={props.walletEnabled}
          instapayEnabled={props.instapayEnabled}
          onlyTender={props.unrecorded === null ? null : kindOfMethod(props.unrecorded.method)}
          onTileKeyDown={props.onTileKeyDown}
          onTenderSelect={props.onTenderSelect}
        />
      )}

      {/* S3d mode: entry component for the selected tender. */}
      {/* `entryOpen` already requires an attempt id; the second test only narrows the type. */}
      {props.entryOpen && props.paymentAttemptId !== null && (
        <TenderEntry {...props} paymentAttemptId={props.paymentAttemptId} />
      )}
    </div>
  );
}
