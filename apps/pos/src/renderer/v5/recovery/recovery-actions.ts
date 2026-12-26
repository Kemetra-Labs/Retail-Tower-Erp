import type { ManagerActionKind } from '../../../shared/operator/manager-action-kinds';
import type {
  RecoveryBridgeAPI,
  RecoveryHeldCartView,
  RecoverySetAsideView,
  RecoveryStuckAttemptView,
} from '../../../shared/operator/recovery';
import { formatCheckoutMoney } from '../../ui/payments/format-checkout-money';
import { parseCurrencyToMinor } from '../../ui/payments/parse-currency-to-minor';
import { normalizeDigits } from '../shift/shift-format';
import { RECOVERY_COPY, batchCancelled, recoveryOutsideCopy } from './recovery-copy';

/**
 * RT-441 (RT-116 §5.2) — the three manager recovery actions, without React:
 * which approval each consumes, what it needs besides the approval, and the
 * bridge call that spends the approval.
 */

/** RT-1563: a snapshot main took of the parked drafts the manager selected (the approval binds it). */
export interface ParkedBatch {
  batch_id: string;
  count: number;
  total_minor: number;
  /** Selected carts main left out (no longer a parked draft); they are not cancelled. */
  excluded: number;
}

export type RecoveryAction =
  | { kind: 'complete'; stuck: RecoveryStuckAttemptView }
  | { kind: 'cancel_attempt'; stuck: RecoveryStuckAttemptView }
  | { kind: 'close_set_aside'; sale: RecoverySetAsideView }
  | { kind: 'cancel_cart'; cart: RecoveryHeldCartView }
  | { kind: 'cancel_parked_batch'; batch: ParkedBatch };

export const RECOVERY_ACTION_KIND: Readonly<Record<RecoveryAction['kind'], ManagerActionKind>> =
  Object.freeze({
    complete: 'recovery.complete_attempt',
    cancel_attempt: 'recovery.cancel_attempt',
    close_set_aside: 'recovery.cancel_attempt',
    cancel_cart: 'recovery.cancel_held_cart',
    cancel_parked_batch: 'recovery.cancel_held_carts',
  });

export const RECOVERY_ACTION_TITLE: Readonly<Record<RecoveryAction['kind'], string>> =
  Object.freeze({
    complete: RECOVERY_COPY.complete,
    cancel_attempt: RECOVERY_COPY.cancelPayment,
    close_set_aside: RECOVERY_COPY.closeSale,
    cancel_cart: RECOVERY_COPY.cancelSale,
    cancel_parked_batch: RECOVERY_COPY.cancelParkedTitle,
  });

/** The approval's subject: the held cart, the batch snapshot, or the stuck payment attempt. */
export function recoverySubjectOf(action: RecoveryAction): string {
  if (action.kind === 'cancel_parked_batch') return action.batch.batch_id;
  if (action.kind === 'close_set_aside') return action.sale.payment_attempt_id;
  return action.kind === 'cancel_cart' ? action.cart.cart_id : action.stuck.payment_attempt_id;
}

/** What the action itself needs besides the approval: cash, or confirmations. */
export interface RecoveryExtras {
  cash: string;
  cashReturned: boolean;
  cardVoided: boolean;
}

export const NO_EXTRAS: RecoveryExtras = Object.freeze({
  cash: '',
  cashReturned: false,
  cardVoided: false,
});

/** The cash typed for the remaining balance, in minor units, or null. */
function cashMinor(extras: RecoveryExtras): number | null {
  return parseCurrencyToMinor(normalizeDigits(extras.cash));
}

function cashCovers(stuck: RecoveryStuckAttemptView, extras: RecoveryExtras): boolean {
  if (stuck.remaining_minor === 0) return true;
  const cash = cashMinor(extras);
  return cash !== null && cash >= stuck.remaining_minor;
}

/** The payment a cancel ends, and the money on it that needs its confirmation first. */
export type RecoveryTender = Pick<
  RecoveryStuckAttemptView,
  'payment_attempt_id' | 'cash_minor' | 'card_minor'
>;

/** RTV-116: an unrecorded charge may stand on the machine as a recorded one does. */
export function tenderOf(sale: RecoverySetAsideView | RecoveryStuckAttemptView): RecoveryTender {
  return {
    payment_attempt_id: sale.payment_attempt_id,
    cash_minor: sale.cash_minor,
    card_minor: sale.card_minor + sale.uncertain_card_minor,
  };
}

function tenderConfirmed(tender: RecoveryTender, extras: RecoveryExtras): boolean {
  const cashOk = tender.cash_minor === 0 || extras.cashReturned;
  const cardOk = tender.card_minor === 0 || extras.cardVoided;
  return cashOk && cardOk;
}

export function recoveryExtrasReady(action: RecoveryAction, extras: RecoveryExtras): boolean {
  if (action.kind === 'complete') return cashCovers(action.stuck, extras);
  if (action.kind === 'cancel_attempt') return tenderConfirmed(tenderOf(action.stuck), extras);
  if (action.kind === 'close_set_aside') {
    return tenderConfirmed(tenderOf(action.sale), extras);
  }
  return true;
}

/** `tone: 'warning'`: it ran and changed nothing (a bulk cancel whose carts had all changed). */
export type RecoveryOutcome =
  | { ok: true; message: string; tone?: 'warning' }
  | { ok: false; reason: string };

function changeNote(changeDueMinor: number): string {
  return changeDueMinor > 0
    ? ` ${RECOVERY_COPY.change}: ${formatCheckoutMoney(changeDueMinor)}`
    : '';
}

async function completeAttempt(
  bridge: RecoveryBridgeAPI,
  stuck: RecoveryStuckAttemptView,
  approval_id: string,
  extras: RecoveryExtras,
): Promise<RecoveryOutcome> {
  // Cash is sent only when something remains; a fully tendered sale needs none.
  const cash = stuck.remaining_minor > 0 ? cashMinor(extras) : null;
  const answer = await bridge.completeAttempt({
    payment_attempt_id: stuck.payment_attempt_id,
    approval_id,
    ...(cash === null ? {} : { cash_received_minor: cash }),
  });
  if (answer.kind !== 'completed') return { ok: false, reason: answer.reason };
  return { ok: true, message: `${RECOVERY_COPY.completed}${changeNote(answer.change_due_minor)}` };
}

async function cancelAttempt(
  bridge: RecoveryBridgeAPI,
  tender: RecoveryTender,
  approval: { readonly approval_id: string; readonly extras: RecoveryExtras },
  message: string,
): Promise<RecoveryOutcome> {
  const { approval_id, extras } = approval;
  // Each confirmation is sent only when its tender is live (§5.2).
  const answer = await bridge.cancelAttempt({
    payment_attempt_id: tender.payment_attempt_id,
    approval_id,
    ...(tender.cash_minor > 0 ? { cash_returned_confirmed: extras.cashReturned } : {}),
    ...(tender.card_minor > 0 ? { card_void_confirmed_on_terminal: extras.cardVoided } : {}),
  });
  return answer.kind === 'cancelled' ? { ok: true, message } : { ok: false, reason: answer.reason };
}

async function cancelHeldCart(
  bridge: RecoveryBridgeAPI,
  cart: RecoveryHeldCartView,
  approval_id: string,
): Promise<RecoveryOutcome> {
  const answer = await bridge.cancelHeldCart({ cart_id: cart.cart_id, approval_id });
  return answer.kind === 'cancelled'
    ? { ok: true, message: RECOVERY_COPY.cancelledSale }
    : { ok: false, reason: answer.reason };
}

async function cancelParkedBatch(
  bridge: RecoveryBridgeAPI,
  batch: ParkedBatch,
  approval_id: string,
): Promise<RecoveryOutcome> {
  const answer = await bridge.cancelHeldCarts({ batch_id: batch.batch_id, approval_id });
  if (answer.kind !== 'cancelled_batch') return { ok: false, reason: answer.reason };
  // Only what main reports cancelled is claimed; a sale that changed in between is named, not hidden.
  if (answer.cancelled_cart_ids.length === 0) {
    return { ok: true, message: RECOVERY_COPY.batchNoneCancelled, tone: 'warning' };
  }
  const left = answer.skipped.length;
  const note = left === 0 ? '' : ` ${RECOVERY_COPY.skippedLabel}: ${String(left)}.`;
  return { ok: true, message: `${batchCancelled(answer.cancelled_cart_ids.length)}${note}` };
}

/** Spend `approval_id` on the action. */
export function performRecoveryAction(
  bridge: RecoveryBridgeAPI,
  action: RecoveryAction,
  approval_id: string,
  extras: RecoveryExtras,
): Promise<RecoveryOutcome> {
  if (action.kind === 'complete') return completeAttempt(bridge, action.stuck, approval_id, extras);
  if (action.kind === 'cancel_attempt') {
    const { stuck } = action;
    // RTV-116: main closes the whole sale when its card charge was never recorded.
    const message =
      stuck.uncertain_card_minor > 0
        ? recoveryOutsideCopy(stuck.outside_payments).closed
        : RECOVERY_COPY.cancelledPayment;
    return cancelAttempt(bridge, tenderOf(stuck), { approval_id, extras }, message);
  }
  if (action.kind === 'close_set_aside') {
    const tender = tenderOf(action.sale);
    const { closed } = recoveryOutsideCopy(action.sale.outside_payments);
    return cancelAttempt(bridge, tender, { approval_id, extras }, closed);
  }
  if (action.kind === 'cancel_parked_batch') {
    return cancelParkedBatch(bridge, action.batch, approval_id);
  }
  return cancelHeldCart(bridge, action.cart, approval_id);
}
