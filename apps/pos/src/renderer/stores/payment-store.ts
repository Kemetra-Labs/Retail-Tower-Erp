import { create } from 'zustand';

import type { PaymentIntentEnvelope } from '../../shared/cart/handoff-envelope.js';
import { freezeEnvelope } from '../../shared/cart/handoff-envelope.js';
import type {
  ExternalMethod,
  PaymentAttemptRendererView,
  RefusalReason,
} from '../../shared/payments/types.js';

/**
 * 006-payments-tender — payment store.
 *
 * Two independent slices:
 *   - **envelope** (Slice 1): the frozen `PaymentIntentEnvelope` received
 *     from the Sale cart controller after a successful handoff.
 *   - **paymentSlice** (S3d / T150): a read-only mirror of the
 *     main-process `PaymentAttemptRendererView` projection returned by
 *     `payments.read` / `payments.subscribe`. Components own the bridge
 *     calls and dispatch into the store on each response. The store
 *     does NOT call the bridge itself (AD-1: main owns FSM).
 *
 * SECURITY: The envelope reference is frozen on mount. The payment
 * attempt projection is the renderer-minimised view (FR-017) — voucher
 * tokens, attribution_operator_id, and last_action_id are absent by
 * construction at the main-process projection layer; nothing here can
 * accidentally leak them.
 */

export interface PaymentState {
  envelope: Readonly<PaymentIntentEnvelope> | null;
  /**
   * Latest snapshot returned by `payments.read` or `payments.subscribe`.
   * Null when no attempt is active (initial state, or after `clearAttempt`).
   */
  paymentSlice: Readonly<PaymentAttemptRendererView> | null;
  /**
   * The handoff the current attempt belongs to (the envelope mounted when the
   * snapshot was applied). Lets a remounted checkout keep a started attempt
   * for the same sale instead of forgetting it while main still holds it.
   */
  attemptHandoffId: string | null;
  /**
   * RT-256 — external-card facts for the mounted handoff that must outlive a
   * Checkout remount and `clearAttempt` (a cancel clears the attempt):
   *   - `appliedCardLineIds`: card lines main confirmed applying (kept even when
   *     the follow-up read failed and the projection does not show them);
   *   - `cardApplyAttempted`: a card apply was sent for this handoff, whatever
   *     its outcome (a lost response may still mean main committed it);
   *   - `voidRequired`: a cancel reversed one of them locally, so the charge may
   *     still stand on the terminal (M-P13).
   * Renderer memory only: lost on restart, like the Undo token (RT-245).
   * Cleared when a different handoff is mounted, or on reset.
   */
  cardSafety: CardSafety | null;
  /**
   * RT-298 — cancel recovery for the mounted handoff's attempt, kept across a
   * Checkout remount so a retry still replays the same idempotency key and a
   * hold still closes payment actions:
   *   - `key`: the cancel key, minted once per attempt;
   *   - `hold`: `in_flight` (a cancel was sent and has not answered yet),
   *     `unconfirmed` (a cancel whose outcome main could not confirm) or
   *     `live_tender` (force-failed with live tender: main refuses any payment).
   * Renderer memory only. Cleared when a different handoff is mounted, on
   * reset, or once a cancel outcome is applied.
   */
  cancelRecovery: CancelRecovery | null;
  /**
   * RT-356 — the attempt a tender apply (any type) was sent on, whatever its
   * outcome. Kept across a Checkout remount so a failed re-read says «تم تسجيل
   * المبلغ» (M-P15) only when money may be on the attempt, and M-P27 otherwise.
   * Renderer memory only. Cleared with the attempt and on reset.
   */
  tenderSentAttemptId: string | null;
  /**
   * RT-340 — a refused or lost settle whose read-back failed: the attempt and
   * the confirm's refusal reason (null when the confirm itself failed). Kept
   * across a Checkout remount so the resumed read makes the same copy decision
   * (Codex P2 on #626). Cleared once main has been read, with the attempt, and
   * on reset.
   */
  confirmReadPending: ConfirmReadPending | null;
  /**
   * RTV-84 — card charges main has not recorded, one per cart. Keyed by cart, and
   * the one field `reset()` keeps: main re-attaches the same cart to its cashier at
   * the next sign-in, under a new attempt, and the charge on the machine still
   * stands. Read only through the mounted envelope's cart, so no other sale or
   * operator sees it.
   *
   * RTV-116 — when main could hold the charge (`heldByMain`) it survives a restart
   * too, and any read of the attempt brings it back here. Renderer memory is the
   * fallback for a charge main never got to hold.
   */
  unrecordedCardCharges: readonly UnrecordedCardCharge[];
}

export interface ConfirmReadPending {
  readonly attemptId: string;
  readonly reason: RefusalReason | null;
}

export type CancelHold = 'none' | 'in_flight' | 'unconfirmed' | 'live_tender';

export interface CancelRecovery {
  readonly handoffId: string;
  readonly attemptId: string;
  readonly key: string;
  readonly hold: CancelHold;
}

/** RTV-170 — what an outside payment was: the card machine, a mobile wallet or InstaPay. */
export type OutsideKind = 'card' | ExternalMethod;

export interface CardSafety {
  readonly handoffId: string;
  readonly appliedCardLineIds: readonly string[];
  readonly cardApplyAttempted: boolean;
  readonly voidRequired: boolean;
  /** RTV-170 — what those facts are about. Absent: only the card machine. */
  readonly kinds?: readonly OutsideKind[];
}

/** RTV-84 — a card charged on the standalone machine for a cart, not recorded here. */
export interface UnrecordedCardCharge {
  readonly cartId: string;
  /** What the machine was told to charge; only this amount may be recorded for it. */
  readonly amountMinor: number;
  /** RTV-170 — a wallet or InstaPay payment; absent for a card. */
  readonly method?: ExternalMethod;
  /**
   * RTV-116 — main holds the charge on the sale's own payment: it is recorded, set
   * aside, or closed by a manager. Main refuses a cancel, so none is offered.
   */
  readonly heldByMain?: true;
}

export interface PaymentStore extends PaymentState {
  /** Freeze and store the envelope. Idempotent: re-mounting with a new envelope replaces the old one. */
  mount(envelope: PaymentIntentEnvelope): void;
  /**
   * Apply a fresh snapshot from `payments.read` or `payments.subscribe`.
   * Re-applying with a new snapshot replaces the prior one; this is how
   * state transitions (started → settled / cancelled / failed) reach
   * the renderer.
   */
  applyAttemptSnapshot(view: PaymentAttemptRendererView): void;
  /** Clear only the paymentSlice (leaves the Slice-1 envelope intact). */
  clearAttempt(): void;
  /** Clear both slices (e.g. on void or new cart). */
  reset(): void;
  /** RT-256 — a card apply was sent for the mounted handoff (outcome unknown yet). */
  recordCardApplyAttempted(method?: ExternalMethod): void;
  /** RT-256 — main confirmed a card line for the mounted handoff. */
  recordCardApplied(tenderLineId: string): void;
  /** RT-256 — a cancel reversed a card line of the mounted handoff (M-P13). */
  markCardVoidRequired(): void;
  /**
   * RTV-84 — a card apply was refused or its answer was lost. Stands, for its own
   * cart only, until main shows a card line there or a cancel asks for the void.
   */
  markCardChargeUnrecorded(charge: UnrecordedCardCharge): void;
  /** RT-298 — the cancel key for `attemptId`: minted once, then reused by every retry. */
  cancelKeyFor(attemptId: string): string;
  /** RT-340 — record or clear the pending confirm read-back. */
  setConfirmReadPending(pending: ConfirmReadPending | null): void;
  /** RT-356 — a tender apply was sent on `attemptId` (outcome unknown yet). */
  recordTenderApplySent(attemptId: string): void;
  /** RT-298 — set the hold on the recorded cancel (no-op when none is recorded). */
  setCancelHold(hold: CancelHold): void;
  /** RT-298 — a cancel outcome was applied: forget the key and any hold. */
  clearCancelRecovery(): void;
}

/** RTV-116 — the card charge main holds unrecorded on this attempt, if any. */
function heldCardLine(
  view: PaymentAttemptRendererView,
): PaymentAttemptRendererView['tender_lines'][number] | undefined {
  return view.tender_lines.find(
    (l) => l.tender_type === 'external_card_terminal' && l.state === 'applying',
  );
}

/**
 * Why sign-out must wait, if it must: `open` — main holds a started attempt;
 * `uncertain` — RTV-116, that attempt holds an unrecorded card charge, which is
 * recorded or set aside, never cancelled;
 * `held` — RT-298, the attempt is force-failed with live tender and only a
 * manager can move on (signing out would drop the attempt and its guidance).
 */
export function signOutBlock(
  s: PaymentState,
): 'open' | 'uncertain' | 'uncertain_transfer' | 'held' | null {
  const slice = s.paymentSlice;
  if (slice === null) return null;
  if (slice.state === 'started') {
    const line = heldCardLine(slice);
    if (line === undefined) return 'open';
    return line.external_method === undefined ? 'uncertain' : 'uncertain_transfer';
  }
  const held =
    s.cancelRecovery?.hold === 'live_tender' &&
    s.cancelRecovery.attemptId === slice.payment_attempt_id;
  return held ? 'held' : null;
}

/** The card-safety record for `handoffId`, starting fresh for a different handoff. */
function cardSafetyFor(current: CardSafety | null, handoffId: string): CardSafety {
  return current?.handoffId === handoffId
    ? current
    : { handoffId, appliedCardLineIds: [], cardApplyAttempted: false, voidRequired: false };
}

type UnrecordedCharges = readonly UnrecordedCardCharge[];

/** The charges without this sale's own: it is recorded, or its cancel took over (M-P13). */
function withoutThisSale(s: PaymentState): UnrecordedCharges {
  return s.unrecordedCardCharges.filter((c) => c.cartId !== s.envelope?.cart_id);
}

/** RTV-84 — main's own view shows the card line, so the charge is recorded after all. */
function chargesAfterRead(s: PaymentState, view: PaymentAttemptRendererView): UnrecordedCharges {
  const held = heldCardLine(view);
  if (held !== undefined && s.envelope !== null) {
    const { cart_id: cartId } = s.envelope;
    return [
      ...withoutThisSale(s),
      {
        cartId,
        amountMinor: held.amount_applied_minor,
        ...(held.external_method === undefined ? {} : { method: held.external_method }),
        heldByMain: true,
      },
    ];
  }
  const recorded = view.tender_lines.some(
    (l) => l.tender_type === 'external_card_terminal' && l.state === 'applied',
  );
  return recorded ? withoutThisSale(s) : s.unrecordedCardCharges;
}

/** RTV-84 — the card charge that may stand for the mounted sale with nothing recorded here. */
export function unrecordedCardCharge(s: PaymentState): UnrecordedCardCharge | null {
  return s.unrecordedCardCharges.find((c) => c.cartId === s.envelope?.cart_id) ?? null;
}

type OutsideFacts = Pick<PaymentState, 'cardSafety' | 'envelope' | 'paymentSlice'> &
  Pick<PaymentState, 'unrecordedCardCharges'>;

/** The kinds this Checkout's card-safety facts are about. */
function safetyKinds(safety: CardSafety | null): readonly OutsideKind[] {
  if (safety === null) return [];
  if (safety.kinds !== undefined) return safety.kinds;
  const card =
    safety.cardApplyAttempted || safety.voidRequired || safety.appliedCardLineIds.length > 0;
  return card ? ['card'] : [];
}

/**
 * RTV-170 — every outside payment that may stand for the mounted sale: applied or sent in this
 * Checkout, on main's own lines, or not recorded. Decides what a cancel asks the cashier to undo.
 */
export function outsideKinds(s: OutsideFacts): readonly OutsideKind[] {
  const kinds = new Set(
    s.cardSafety?.handoffId === s.envelope?.handoff_action_id ? safetyKinds(s.cardSafety) : [],
  );
  for (const line of s.paymentSlice?.tender_lines ?? []) {
    if (line.tender_type !== 'external_card_terminal' || line.state === 'refused') continue;
    kinds.add(line.external_method ?? 'card');
  }
  const charge = s.unrecordedCardCharges.find((c) => c.cartId === s.envelope?.cart_id);
  if (charge !== undefined) kinds.add(charge.method ?? 'card');
  return [...kinds];
}

/** The kinds as `CardSafety` keeps them: nothing to say while there is only a card. */
function kindsField(kinds: readonly OutsideKind[]): Pick<CardSafety, 'kinds'> {
  return kinds.some((kind) => kind !== 'card') ? { kinds } : {};
}

/** RTV-116 — main keeps that charge as a held line: a cancel is refused, a set-aside is possible. */
export function isCardChargeHeld(charge: UnrecordedCardCharge | null): boolean {
  return charge?.heldByMain === true;
}

const INITIAL: PaymentState = {
  envelope: null,
  paymentSlice: null,
  attemptHandoffId: null,
  cardSafety: null,
  cancelRecovery: null,
  tenderSentAttemptId: null,
  confirmReadPending: null,
  unrecordedCardCharges: [],
};

export const usePaymentStore = create<PaymentStore>((set, get) => ({
  ...INITIAL,
  mount: (envelope) => {
    // A different sale's envelope never inherits the previous attempt.
    set((s) => {
      const same = (handoffId: string | undefined): boolean =>
        handoffId === envelope.handoff_action_id;
      const cardSafety = same(s.cardSafety?.handoffId) ? s.cardSafety : null;
      const cancelRecovery = same(s.cancelRecovery?.handoffId) ? s.cancelRecovery : null;
      return s.attemptHandoffId !== null && s.attemptHandoffId !== envelope.handoff_action_id
        ? {
            envelope: freezeEnvelope(envelope),
            paymentSlice: null,
            attemptHandoffId: null,
            cardSafety,
            cancelRecovery,
            tenderSentAttemptId: null,
            confirmReadPending: null,
          }
        : { envelope: freezeEnvelope(envelope), cardSafety, cancelRecovery };
    });
  },
  applyAttemptSnapshot: (view) => {
    set((s) => ({
      paymentSlice: view,
      attemptHandoffId: s.envelope?.handoff_action_id ?? null,
      unrecordedCardCharges: chargesAfterRead(s, view),
    }));
  },
  clearAttempt: () => {
    set({
      paymentSlice: null,
      attemptHandoffId: null,
      tenderSentAttemptId: null,
      confirmReadPending: null,
    });
  },
  setConfirmReadPending: (pending) => {
    set({ confirmReadPending: pending });
  },
  recordTenderApplySent: (attemptId) => {
    set({ tenderSentAttemptId: attemptId });
  },
  reset: () => {
    // RTV-84: the machine's charge outlives the session, so its record does too.
    set((s) => ({ ...INITIAL, unrecordedCardCharges: s.unrecordedCardCharges }));
  },
  recordCardApplyAttempted: (method) => {
    set((s) => {
      const handoffId = s.envelope?.handoff_action_id;
      if (handoffId === undefined) return {};
      return {
        cardSafety: {
          ...cardSafetyFor(s.cardSafety, handoffId),
          cardApplyAttempted: true,
          ...kindsField([...new Set([...outsideKinds(s), method ?? ('card' as const)])]),
        },
      };
    });
  },
  recordCardApplied: (tenderLineId) => {
    set((s) => {
      const handoffId = s.envelope?.handoff_action_id;
      if (handoffId === undefined) return {};
      const record = cardSafetyFor(s.cardSafety, handoffId);
      // Main confirmed this apply, so no charge is left unrecorded (RTV-84).
      const unrecordedCardCharges = withoutThisSale(s);
      if (record.appliedCardLineIds.includes(tenderLineId)) {
        return { cardSafety: record, unrecordedCardCharges };
      }
      return {
        unrecordedCardCharges,
        cardSafety: { ...record, appliedCardLineIds: [...record.appliedCardLineIds, tenderLineId] },
      };
    });
  },
  markCardVoidRequired: () => {
    set((s) => {
      const handoffId = s.envelope?.handoff_action_id;
      if (handoffId === undefined) return {};
      return {
        cardSafety: {
          ...cardSafetyFor(s.cardSafety, handoffId),
          voidRequired: true,
          // The cancel clears the attempt, so what it leaves standing outside is kept here.
          ...kindsField(outsideKinds(s)),
        },
        unrecordedCardCharges: withoutThisSale(s),
      };
    });
  },
  markCardChargeUnrecorded: (charge) => {
    set((s) => {
      const { unrecordedCardCharges: charges } = s;
      // What main already holds stays held, whatever this attempt's answer was (RTV-116).
      if (charges.some((c) => c.cartId === charge.cartId && c.heldByMain === true)) return {};
      return {
        unrecordedCardCharges: [...charges.filter((c) => c.cartId !== charge.cartId), charge],
      };
    });
  },
  cancelKeyFor: (attemptId) => {
    const s = get();
    const handoffId = s.envelope?.handoff_action_id;
    const held = s.cancelRecovery;
    if (held?.handoffId === handoffId && held?.attemptId === attemptId) return held.key;
    const key = crypto.randomUUID();
    if (handoffId !== undefined) {
      set({ cancelRecovery: { handoffId, attemptId, key, hold: 'none' } });
    }
    return key;
  },
  setCancelHold: (hold) => {
    set((s) =>
      s.cancelRecovery === null ? {} : { cancelRecovery: { ...s.cancelRecovery, hold } },
    );
  },
  clearCancelRecovery: () => {
    set({ cancelRecovery: null });
  },
}));
