/**
 * RT-17 slice 4 — shared types for the shift cash-up bridge (`shiftCashup.*`).
 *
 * Money is integer minor units only. Nothing here carries a `users.id`, the
 * Idempotency-Key, a request body or a server answer: those stay in the main
 * process. Nothing here reveals the expected cash either: the cashier's count
 * is blind (10920 decision 2), so
 *   • the status shows the open shift's float and movement totals only;
 *   • a pay-out above the expected drawer cash is answered with the generic
 *     `pay_out_not_accepted` (no amount, no bound — 10941 item 3);
 *   • the close answers its id and time only — except an approved close of a
 *     non-zero variance, which answers its variance after the commit, with
 *     the manager present (review round 1 P2-3).
 *
 * Part 2 (option A, owner approval in RT-17 comment 10943): a non-zero
 * variance closes only with a manager's approval, verified main-side against
 * the terminal's local manager PIN records; the verified manager (never the
 * closing cashier) becomes the approver. Review round 1: the approver is
 * named by an opaque `managerRef` from `listEnrolledManagers` (never a
 * users.id) and checked with that manager's own PIN; the PIN is checked only
 * when the close would otherwise be refused `variance_approval_required`. A
 * PIN crosses the bridge inward only, and is never echoed. A manager enrols
 * (or, with the current PIN, replaces) their PIN with `enrollManagerPin`.
 */

/** The pay-in / pay-out reasons of `pos-shifts` 1.1.0-draft. */
export const SHIFT_MOVEMENT_REASON_CODES = [
  'bank_drop',
  'float_top_up',
  'petty_expense',
  'other',
] as const;
export type ShiftMovementReasonCode = (typeof SHIFT_MOVEMENT_REASON_CODES)[number];

/** A movement note: 1–200 characters, no PII (the contract's bound). */
export const SHIFT_NOTE_MAX_LENGTH = 200;

/** A manager PIN: 6–8 ASCII digits (longer than the cashier's 4–6). */
export const MANAGER_PIN_PATTERN = /^\d{6,8}$/;

/** An enrolled manager's opaque handle: a lower-case UUID (never a users.id). */
export const MANAGER_REF_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Why a `shiftCashup.*` call was refused (closed set; nothing was recorded). */
export const SHIFT_CASHUP_REFUSALS = [
  'feature_disabled',
  'no_session',
  'session_locked',
  // The session has no `users.id` to record the fact with: a manager / admin
  // signed in offline, or a pay-in / pay-out outside a cashier session
  // (RT-1004: a manager signed in online opens and closes their own shift).
  'no_cashier_identity',
  // RT-1004: a manager's normal close is of a shift they opened only.
  'not_shift_opener',
  'invalid_input',
  // RT-278 S1: an opening float, pay-in or count above its plausibility cap
  // (scanner or typing digits). Names no amount and no bound.
  'amount_out_of_range',
  'shift_already_open',
  'shift_not_open',
  'clock_regressed',
  'drawer_activity_pending',
  // RT-440 (spec 024 K4, OP-2): parked sales exist on this terminal; resume
  // or cancel them first. `parkedCount` says how many (nothing else).
  'parked_sales_present',
  // Generic on purpose: never says why, so it reveals no bound on the
  // hidden expected cash (10941 item 3).
  'pay_out_not_accepted',
  // A non-zero variance needs a manager PIN (10920: any variance).
  'variance_approval_required',
  // The approval was not accepted (wrong PIN, unknown or expired manager).
  'approver_invalid',
  // The terminal's manager PINs are locked out after repeated wrong PINs.
  'approver_locked',
  // The approver must not be the closing cashier (10941 "must" 1).
  'approver_is_closer',
  // The count or the drawer moved between the approval and the close: retry.
  'approval_stale',
  // Enrolling a manager PIN needs a manager / admin session signed in online.
  'not_manager',
  // Enrolling needs an online sign-in within the last 2 minutes.
  'reauth_required',
  // The PIN is too easy to guess (repeats, runs, common PINs).
  'pin_too_weak',
  // Replacing a PIN needs the current one, which was missing, wrong or locked.
  'current_pin_required',
  'current_pin_invalid',
  'current_pin_locked',
  // RT-438: revoking a manager PIN found no active record for that handle here.
  'manager_not_found',
  // The till cannot compute the cash-up from its own records.
  'cashup_unavailable',
  'unavailable',
] as const;
export type ShiftCashupRefusal = (typeof SHIFT_CASHUP_REFUSALS)[number];

export interface ShiftCashupRefused {
  kind: 'refused';
  reason: ShiftCashupRefusal;
  /** `parked_sales_present` only: how many parked sales block the close. */
  parkedCount?: number;
}

export interface ShiftOpenRequest {
  openingFloatMinor: number;
  /** RTV-100: the float does not include the cash of an unfinished payment. */
  heldCashExcluded?: boolean;
}

export type ShiftOpenResponse =
  | {
      kind: 'opened';
      shiftId: string;
      openedAt: string;
      /** RTV-154: the till has a drawer and it did not open. */
      drawerFault?: true;
    }
  | ShiftCashupRefused;

export interface ShiftMovementRequest {
  amountMinor: number;
  reasonCode: ShiftMovementReasonCode;
  note?: string;
}

export type ShiftMovementResponse =
  | { kind: 'recorded'; movementId: string; shiftId: string; drawerFault?: true }
  | ShiftCashupRefused;

/** RTV-154: what an opening for shift work came to. */
export type ShiftDrawerOutcome = 'opened' | 'failed' | 'already_opened' | 'no_drawer';

export type ShiftCountDrawerResponse =
  | { kind: 'drawer'; outcome: ShiftDrawerOutcome }
  | ShiftCashupRefused;

/** RTV-155: which slip to print. Every fact on it comes from the till's own records. */
export type ShiftSlipRequest =
  | { kind: 'movement'; movementId: string }
  /** The last closed shift on this till. `reprint` marks it a copy. */
  | { kind: 'close'; reprint?: boolean; shiftId?: string };

export type ShiftSlipResult =
  | { kind: 'printed' }
  | { kind: 'print_failed' }
  | { kind: 'nothing_to_print' }
  | ShiftCashupRefused;

/** The approver of a non-zero variance: a listed manager's handle and PIN. */
export interface ShiftCloseApprover {
  managerRef: string;
  managerPin: string;
}

/** The blind count, with a manager PIN when the count may not match. */
export interface ShiftCloseRequest {
  countedCashMinor: number;
  approver?: ShiftCloseApprover;
}

export type ShiftCloseResponse =
  | {
      kind: 'closed';
      shiftId: string;
      closedAt: string;
      /** Only for an approved close of a non-zero variance (after the commit). */
      varianceMinor?: number;
      /**
       * RT-1498 S7 (RT-196 §3.8, OD-196-7): only when this terminal still has returns whose outcome is
       * not settled. A warning: the close succeeded and Expected Cash never includes them.
       */
      unresolvedReturns?: UnresolvedReturnCounts;
      /**
       * RT-1498 S7: the close succeeded but this terminal's returns could not be counted, so the
       * manager is told to check them (never read as "none").
       */
      unresolvedReturnsUnavailable?: true;
    }
  | ShiftCashupRefused;

/** RT-1498 S7: returns still unresolved at a close; `awaitingSupport` is a subset of `unresolved`. */
export interface UnresolvedReturnCounts {
  unresolved: number;
  awaitingSupport: number;
}

export interface ShiftOpenShiftView {
  shiftId: string;
  openedAt: string;
  currencyCode: string;
  openingFloatMinor: number;
  payInTotalMinor: number;
  payOutTotalMinor: number;
}

export interface ShiftStatusView {
  openShift: ShiftOpenShiftView | null;
  /** RTV-154: this till has a cash drawer. */
  hasDrawer?: boolean;
  /** RT-1442: the latest shift was closed by a manager without a count (server answer). */
  managerClosed: boolean;
  /** The current terminal's unsettled shift facts, by sync state. */
  queue: {
    pending: number;
    waiting: number;
    blocked: number;
    envelopePending: number;
    /** RTV-101: closes held until the server is known to take their void cash lists. */
    serverPending: number;
  };
  /** Unsettled facts and open shifts outside the current pairing. */
  stranded: { unsyncedFacts: number; openShifts: number };
  /** Drawer cash in flight; while non-zero, an open, a pay-out and the close are held. */
  pendingDrawerActivity: {
    refundPayouts: number;
    voidPayouts: number;
    unfinalizedSales: number;
    /** RTV-100: unfinished payments that already hold cash. */
    heldPayments: number;
    /** RTV-100: that cash, net of the change given. */
    heldCashMinor: number;
  };
  /**
   * Refusals of the open shift that answer a probe of the blind count (10941
   * item 3), for a manager to see. Kept in memory: zero again after a restart.
   */
  probeRefusals: { payOut: number; varianceClose: number; approverFailure: number };
}

export type ShiftStatusResponse = { kind: 'status'; status: ShiftStatusView } | ShiftCashupRefused;

/**
 * A signed-in manager's own PIN, and the current one to replace it; the
 * identity and scope are main's.
 */
export interface ShiftManagerPinEnrollRequest {
  managerPin: string;
  currentPin?: string;
}

export type ShiftManagerPinEnrollResponse = { kind: 'enrolled' } | ShiftCashupRefused;

/**
 * RT-438 (RT-114 C4) — revoke a manager PIN on this terminal: the signed-in
 * manager's own when `managerRef` is omitted, else the listed manager's. Main
 * checks the online manager session, the step-up and the scope.
 */
export interface ShiftManagerPinRevokeRequest {
  managerRef?: string;
}

export type ShiftManagerPinRevokeResponse = { kind: 'revoked' } | ShiftCashupRefused;

/** An approver a close may name: the opaque handle and the display name. */
export interface ShiftEnrolledManager {
  managerRef: string;
  displayName: string;
}

export type ShiftEnrolledManagersResponse =
  | { kind: 'managers'; managers: ShiftEnrolledManager[] }
  | ShiftCashupRefused;

/**
 * RT-1003 — the cashier walked away from a blind count they had entered (the
 * approval dialog dismissed, or the close left with an unsent count). The
 * amount only: main derives the cashier, the shift, the id and the time, and
 * records an `abandoned` Count Attempt. The answer says nothing else.
 */
export interface ShiftAbandonCountRequest {
  countedCashMinor: number;
}

export type ShiftAbandonCountResponse = { kind: 'recorded' } | ShiftCashupRefused;

export interface ShiftCashupBridgeAPI {
  open(req: ShiftOpenRequest): Promise<ShiftOpenResponse>;
  payIn(req: ShiftMovementRequest): Promise<ShiftMovementResponse>;
  payOut(req: ShiftMovementRequest): Promise<ShiftMovementResponse>;
  close(req: ShiftCloseRequest): Promise<ShiftCloseResponse>;
  status(): Promise<ShiftStatusResponse>;
  enrollManagerPin(req: ShiftManagerPinEnrollRequest): Promise<ShiftManagerPinEnrollResponse>;
  listEnrolledManagers(): Promise<ShiftEnrolledManagersResponse>;
  revokeManagerPin(req: ShiftManagerPinRevokeRequest): Promise<ShiftManagerPinRevokeResponse>;
  abandonCount(req: ShiftAbandonCountRequest): Promise<ShiftAbandonCountResponse>;
  /** RTV-154: opens the drawer to count the open shift's cash, once per shift. */
  openCountDrawer(): Promise<ShiftCountDrawerResponse>;
  /** RTV-155 */
  printSlip(req: ShiftSlipRequest): Promise<ShiftSlipResult>;
}

/** No drawer cash in flight: every count of `pendingDrawerActivity` at zero. */
export const NO_DRAWER_ACTIVITY: ShiftStatusView['pendingDrawerActivity'] = Object.freeze({
  refundPayouts: 0,
  voidPayouts: 0,
  unfinalizedSales: 0,
  heldPayments: 0,
  heldCashMinor: 0,
});
