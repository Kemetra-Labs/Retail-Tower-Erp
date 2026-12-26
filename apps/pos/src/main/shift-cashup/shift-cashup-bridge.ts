/**
 * RT-17 slice 4 part 1 — the main-side `shiftCashup.*` bridge: the shift
 * cash-up service as the renderer may see it.
 *
 *   • Every typed refusal becomes a closed `{ kind: 'refused', reason }`
 *     envelope. The precise reason is logged main-side only
 *     (`shift_cashup:refused {op, reason}`, closed-set values, P7); an
 *     unexpected failure answers `unavailable` and logs the error's name only.
 *   • Probing the blind count (10941 item 3): a pay-out above the expected
 *     drawer cash answers the generic `pay_out_not_accepted` — no amount, no
 *     bound. The service tallies it (and a close refused for a non-zero
 *     variance) per shift for the status.
 *   • Part 2 (option A, 10943; review round 1): a close may carry an
 *     approver — the opaque `managerRef` of one listed manager and that
 *     manager's PIN. The bridge has the service check it first
 *     (`verifyApprover`: the close's whole pre-check, then — only for a
 *     non-zero variance — that one manager's record, lockout and expiry,
 *     re-checked session and pairing) and passes only the resulting approval
 *     to the close; no approver id ever comes from the renderer. Without an
 *     approver a non-zero variance is refused `variance_approval_required`.
 *     The refusals `approver_invalid` (also for an expired record, logged
 *     `approver_expired`), `approver_locked` and `approver_is_closer` say
 *     nothing about which managers exist; `approval_stale` means the drawer
 *     moved during the check (count again).
 *   • The count stays blind (P2-3): the close answers its id and time, and
 *     the variance (`varianceMinor`) ONLY after an approved close of a
 *     non-zero variance — the manager has just approved it. A close that
 *     needed no approver answers no variance.
 *   • `listEnrolledManagers`: the paired scope's managers with a valid
 *     record, as `{ managerRef, displayName }` copied field by field.
 *   • `enrollManagerPin`: a signed-in manager sets their own PIN
 *     (`manager-pin-enrollment.ts`); the bridge passes the new PIN, and the
 *     current one for a replacement, alone.
 *   • A PIN is never logged or echoed: refusals log closed-set reasons, and an
 *     unexpected failure its error name only.
 *   • Nothing that reveals the expected cash before the close, and no
 *     `users.id`, crosses the bridge: the status is an explicit allowlist (no
 *     `openingUserId`).
 *   • `abandonCount` (RT-1003): the cashier walked away from a count they had
 *     entered; the service records it as an `abandoned` Count Attempt. The
 *     answer is `{ kind: 'recorded' }` alone: no id, amount or variance.
 *
 * Admission (flag, session, lock, cashier or manager identity) is the
 * service's and the enrolment's: every call goes through it.
 */
import type {
  ShiftCashupBridgeAPI,
  ShiftCountDrawerResponse,
  ShiftCloseRequest,
  ShiftCloseResponse,
  UnresolvedReturnCounts,
  ShiftCashupRefusal,
  ShiftCashupRefused,
  ShiftMovementRequest,
  ShiftOpenShiftView,
  ShiftStatusView,
} from '../../shared/shift-cashup/types.js';
import type { ShiftDrawer, ShiftDrawerRequest } from '../drawer/shift-drawer.js';
import type { ShiftSlipService } from './shift-slip-service.js';
import {
  ManagerPinRefusedError,
  type ManagerPinEnrollment,
  type ManagerPinRefusalReason,
} from '../operator/manager-pin-enrollment.js';
import { ShiftCashupSourceError } from './shift-cashup-calculator.js';
import { ShiftCashupStateError, type OpenShiftView } from './shift-cashup-repo.js';
import {
  ShiftCashupRefusedError,
  type CashMovementInput,
  type ShiftCashupRefusalReason,
  type ShiftCashupService,
  type ShiftCashupServiceStatus,
} from './shift-cashup-service.js';
import { ShiftFactInvalidError, type CashMovementKind } from './shift-wire.js';

export const SHIFT_CASHUP_REFUSED_LOG = 'shift_cashup:refused';
export const SHIFT_CASHUP_FAILED_LOG = 'shift_cashup:failed';

type ShiftCashupOp = keyof ShiftCashupBridgeAPI;

export interface ShiftCashupBridgeLogger {
  info(payload: Record<string, unknown>, message: string): void;
  warn(payload: Record<string, unknown>, message: string): void;
}

export interface ShiftCashupBridgeDeps {
  service: ShiftCashupService;
  /** RTV-154: the till's drawer for shift work; absent means no drawer. */
  drawer?: ShiftDrawer;
  /** RTV-155: the shift slips; absent, nothing is printed. */
  slips?: ShiftSlipService;
  enrollment: ManagerPinEnrollment;
  logger: ShiftCashupBridgeLogger;
  /**
   * RT-388 (AD-CASH-001 D-5): a bounded refresh of the shift variance policy,
   * awaited before an open so the open freezes the newest policy the terminal can
   * reach. It never fails or blocks the open: a rejection is ignored (the open
   * freezes the cached policy or the fail-closed fallback).
   */
  beforeOpen?: () => Promise<void>;
  /**
   * RT-1498 S7 (RT-196 §3.8, OD-196-7): this terminal's unresolved returns, read after a close commits
   * so the answer can warn about them. Never consulted before the close and never able to fail it.
   */
  unresolvedReturns?: () => UnresolvedReturnCounts;
  /**
   * RT-1498 S7 (OD-196-7: "counts go in the close summary and the close audit"): record the counts a
   * committed close found, in the POS-local audit. Called only when there is at least one unresolved
   * return; a failure is logged and never changes the close's answer.
   */
  recordUnresolvedReturns?: (closed: ClosedShiftRef, counts: UnresolvedReturnCounts) => void;
}

/** The committed close the unresolved-returns audit is keyed by. */
interface ClosedShiftRef {
  readonly shiftId: string;
  readonly closedAt: string;
}

/** The service's refusals as the renderer sees them (two generic on purpose). */
const SERVICE_REFUSALS: Readonly<Record<ShiftCashupRefusalReason, ShiftCashupRefusal>> = {
  feature_disabled: 'feature_disabled',
  no_session: 'no_session',
  session_locked: 'session_locked',
  no_cashier_identity: 'no_cashier_identity',
  not_shift_opener: 'not_shift_opener',
  pay_out_exceeds_drawer_cash: 'pay_out_not_accepted',
  variance_approval_required: 'variance_approval_required',
  clock_regressed: 'clock_regressed',
  drawer_activity_pending: 'drawer_activity_pending',
  parked_sales_present: 'parked_sales_present',
  approver_invalid: 'approver_invalid',
  approver_locked: 'approver_locked',
  approver_is_closer: 'approver_is_closer',
  approver_expired: 'approver_invalid',
  approval_stale: 'approval_stale',
  aggregate_out_of_range: 'invalid_input',
  amount_out_of_range: 'amount_out_of_range',
};

/** The enrolment's refusals as the renderer sees them. */
const ENROLMENT_REFUSALS: Readonly<Record<ManagerPinRefusalReason, ShiftCashupRefusal>> = {
  feature_disabled: 'feature_disabled',
  no_session: 'no_session',
  session_locked: 'session_locked',
  not_manager: 'not_manager',
  no_manager_identity: 'not_manager',
  invalid_pin: 'invalid_input',
  reauth_required: 'reauth_required',
  pin_too_weak: 'pin_too_weak',
  current_pin_required: 'current_pin_required',
  current_pin_invalid: 'current_pin_invalid',
  current_pin_locked: 'current_pin_locked',
  manager_not_found: 'manager_not_found',
};

/** A known refusal: the precise (logged) reason and the renderer's. */
interface Classified {
  internal: string;
  refusal: ShiftCashupRefusal;
}

function stateRefusal(error: ShiftCashupStateError): ShiftCashupRefusal {
  return error.reason === 'not_dead_lettered' ? 'unavailable' : error.reason;
}

function classify(error: unknown): Classified | null {
  if (error instanceof ShiftCashupRefusedError) {
    return { internal: error.reason, refusal: SERVICE_REFUSALS[error.reason] };
  }
  if (error instanceof ShiftCashupStateError) {
    return { internal: error.reason, refusal: stateRefusal(error) };
  }
  if (error instanceof ShiftFactInvalidError) {
    return { internal: error.reason, refusal: 'invalid_input' };
  }
  if (error instanceof ShiftCashupSourceError) {
    return { internal: error.reason, refusal: 'cashup_unavailable' };
  }
  if (error instanceof ManagerPinRefusedError) {
    return { internal: error.reason, refusal: ENROLMENT_REFUSALS[error.reason] };
  }
  return null;
}

/** RT-440: the blocking count of a `parked_sales_present` refusal. */
function parkedCountOf(error: unknown): number | undefined {
  return error instanceof ShiftCashupRefusedError ? error.parkedCount : undefined;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function openShiftView(open: OpenShiftView | null): ShiftOpenShiftView | null {
  if (open === null) return null;
  return {
    shiftId: open.shiftId,
    openedAt: open.openedAt,
    currencyCode: open.currencyCode,
    openingFloatMinor: open.openingFloatMinor,
    payInTotalMinor: open.payInTotalMinor,
    payOutTotalMinor: open.payOutTotalMinor,
  };
}

/** The renderer's status: an explicit allowlist (see the module header). */
function statusView(status: ShiftCashupServiceStatus): ShiftStatusView {
  const { queue, stranded, pendingDrawerActivity, probeRefusals } = status;
  return {
    openShift: openShiftView(status.openShift),
    managerClosed: status.managerClosed,
    queue: { ...queue },
    stranded: { ...stranded },
    pendingDrawerActivity: { ...pendingDrawerActivity },
    probeRefusals: { ...probeRefusals },
  };
}

function movementOf(kind: CashMovementKind, req: ShiftMovementRequest): CashMovementInput {
  const { amountMinor, reasonCode, note } = req;
  return { kind, amountMinor, reasonCode, ...(note === undefined ? {} : { note }) };
}

/** RTV-154: opens the drawer for a recorded fact; says so only when it did not open. */
async function drawerFor(
  drawer: ShiftDrawer | undefined,
  request: ShiftDrawerRequest,
): Promise<{ drawerFault?: true }> {
  const outcome = await drawer?.open(request);
  return outcome === 'failed' ? { drawerFault: true } : {};
}

/** RTV-154: the drawer for the closing count, before anything is recorded. */
async function openForCount(
  service: ShiftCashupService,
  drawer: ShiftDrawer | undefined,
): Promise<ShiftCountDrawerResponse> {
  const { openShift } = await service.readStatus();
  // Whoever may not close this shift may not open the drawer to count it.
  service.requireCloser();
  if (openShift === null) return { kind: 'refused', reason: 'shift_not_open' };
  const outcome = await drawer?.open({ purpose: 'closing_count', shiftId: openShift.shiftId });
  return { kind: 'drawer', outcome: outcome ?? 'no_drawer' };
}

export function createShiftCashupBridge(deps: ShiftCashupBridgeDeps): ShiftCashupBridgeAPI {
  const { service, enrollment, logger } = deps;

  function refusedFor(op: ShiftCashupOp, error: unknown): ShiftCashupRefused {
    const known = classify(error);
    if (known === null) {
      logger.warn({ op, error: errorName(error) }, SHIFT_CASHUP_FAILED_LOG);
      return { kind: 'refused', reason: 'unavailable' };
    }
    logger.info({ op, reason: known.internal }, SHIFT_CASHUP_REFUSED_LOG);
    const parkedCount = parkedCountOf(error);
    return parkedCount === undefined
      ? { kind: 'refused', reason: known.refusal }
      : { kind: 'refused', reason: known.refusal, parkedCount };
  }

  async function attempt<T>(
    op: ShiftCashupOp,
    run: () => T | Promise<T>,
  ): Promise<T | ShiftCashupRefused> {
    try {
      return await run();
    } catch (error) {
      return refusedFor(op, error);
    }
  }

  /**
   * The approval comes from the service's own check of the handle and PIN,
   * never from the request (part 2, 10943); null when the count needs none.
   */
  async function close(req: ShiftCloseRequest): Promise<ShiftCloseResponse> {
    const { countedCashMinor } = req;
    const approver =
      req.approver === undefined
        ? null
        : await service.verifyApprover({
            countedCashMinor,
            managerRef: req.approver.managerRef,
            managerPin: req.approver.managerPin,
          });
    const closed = service.closeShift({
      countedCashMinor,
      ...(approver === null ? {} : { approver }),
    });
    const answer = { kind: 'closed' as const, shiftId: closed.shiftId, closedAt: closed.closedAt };
    if (approver !== null) deps.slips?.noteApprovedClose(closed.shiftId);
    return {
      ...answer,
      ...(approver === null ? {} : { varianceMinor: closed.varianceMinor }),
      ...unresolvedAtClose(answer),
    };
  }

  /**
   * RT-1498 S7: after a committed close, what the answer says about unresolved returns: their counts
   * (also recorded in the local audit), that they could not be counted, or nothing when there are none.
   */
  function unresolvedAtClose(closed: ClosedShiftRef): {
    unresolvedReturns?: UnresolvedReturnCounts;
    unresolvedReturnsUnavailable?: true;
  } {
    if (deps.unresolvedReturns === undefined) return {};
    let counts: UnresolvedReturnCounts;
    try {
      counts = { ...deps.unresolvedReturns() };
    } catch (error) {
      deps.logger.warn(
        { op: 'close', err: error instanceof Error ? error.name : 'unknown' },
        'shift_cashup:unresolved_returns_count_failed',
      );
      return { unresolvedReturnsUnavailable: true };
    }
    if (counts.unresolved <= 0) return {};
    try {
      deps.recordUnresolvedReturns?.(
        { shiftId: closed.shiftId, closedAt: closed.closedAt },
        counts,
      );
    } catch (error) {
      deps.logger.warn(
        { op: 'close', err: error instanceof Error ? error.name : 'unknown' },
        'shift_cashup:unresolved_returns_audit_failed',
      );
    }
    return { unresolvedReturns: counts };
  }

  /** RT-388: the policy refresh before an open; its failure is never the open's. */
  async function refreshBeforeOpen(): Promise<void> {
    try {
      await deps.beforeOpen?.();
    } catch {
      // The open freezes the cached policy, or the fail-closed fallback.
    }
  }

  function move(op: 'payIn' | 'payOut', kind: CashMovementKind, req: ShiftMovementRequest) {
    return attempt(op, async () => {
      const moved = service.recordCashMovement(movementOf(kind, req));
      const fault = await drawerFor(deps.drawer, {
        purpose: kind === 'pay_in' ? 'cash_in' : 'cash_out',
        ...moved,
      });
      return { kind: 'recorded' as const, ...moved, ...fault };
    });
  }

  return {
    open: (req) =>
      attempt('open', async () => {
        await refreshBeforeOpen();
        const opened = service.openShift({
          openingFloatMinor: req.openingFloatMinor,
          ...(req.heldCashExcluded === undefined ? {} : { heldCashExcluded: req.heldCashExcluded }),
        });
        const fault = await drawerFor(deps.drawer, {
          purpose: 'opening_float',
          shiftId: opened.shiftId,
        });
        return { kind: 'opened' as const, ...opened, ...fault };
      }),
    payIn: (req) => move('payIn', 'pay_in', req),
    payOut: (req) => move('payOut', 'pay_out', req),
    close: (req) => attempt('close', () => close(req)),
    status: () =>
      attempt('status', async () => ({
        kind: 'status' as const,
        status: {
          ...statusView(await service.readStatus()),
          hasDrawer: deps.drawer?.hasDrawer() ?? false,
        },
      })),
    enrollManagerPin: (req) =>
      attempt('enrollManagerPin', async () => {
        const { managerPin, currentPin } = req;
        await enrollment.enroll({
          managerPin,
          ...(currentPin === undefined ? {} : { currentPin }),
        });
        return { kind: 'enrolled' as const };
      }),
    revokeManagerPin: (req) =>
      attempt('revokeManagerPin', async () => {
        await enrollment.revoke(req.managerRef === undefined ? {} : { managerRef: req.managerRef });
        return { kind: 'revoked' as const };
      }),
    listEnrolledManagers: () =>
      attempt('listEnrolledManagers', () => ({
        kind: 'managers' as const,
        managers: service.listApprovers().map((m) => ({
          managerRef: m.managerRef,
          displayName: m.displayName,
        })),
      })),
    abandonCount: (req) =>
      attempt('abandonCount', () => {
        service.recordAbandonedCount({ countedCashMinor: req.countedCashMinor });
        return { kind: 'recorded' as const };
      }),
    openCountDrawer: () => attempt('openCountDrawer', () => openForCount(service, deps.drawer)),
    printSlip: (req) =>
      attempt('printSlip', () => deps.slips?.print(req) ?? { kind: 'nothing_to_print' as const }),
  };
}
