import type { IpcMain, IpcMainInvokeEvent } from 'electron';

import type {
  CancelTakeoverRequest,
  CancelTakeoverResponse,
  CashierSignInRequest,
  ConfirmTakeoverRequest,
  ConfirmTakeoverResponse,
  ForceCloseShiftRequest,
  ForceCloseShiftResponse,
  ListBranchRosterResponse,
  ListStuckShiftsResponse,
  ManagerAdminSignInRequest,
  OperatorSessionBridgeView,
  ProvisionCashierPinRequest,
  ProvisionCashierPinResponse,
  ResetCashierPinRequest,
  ResetCashierPinResponse,
  SignInResponse,
  SignOutResponse,
  UnlockCashierRequest,
  UnlockCashierResponse,
} from '../../shared/bridge-api.js';
import { OPERATOR_IPC_CHANNELS } from '../../shared/operator/channels.js';
import type { CashierSignInHandler, SignInHandler } from '../operator/sign-in-handler.js';
import type { SignOutHandler } from '../operator/sign-out-handler.js';
import type { RosterHandler } from '../operator/roster-handler.js';
import type { SessionManager } from '../operator/session-manager.js';
import type { InactivityMonitor } from '../operator/inactivity-monitor.js';
import type { PairingStore } from '../pairing/store.js';
import { OperatorRefusalError, type OperatorRefusal } from '../../shared/audit/event-shape.js';
import type { AuditEmitter } from '../audit/audit-emitter.js';
import type { TakeoverHandler } from '../operator/takeover-handler.js';
import type { PinManagementHandler } from '../operator/pin-management.js';
import type { ForcedCloseHandler } from '../operator/forced-close-handler.js';
import type { StuckShiftsHandler } from '../operator/stuck-shifts-handler.js';
import { FORCED_CLOSE_REASONS } from '../../shared/audit/payload-schemas.js';

/**
 * 004-operator-session — `operator:*` IPC handlers (S1 wave 1 + T048).
 *
 * Mirrors the pattern from `src/main/ipc/pairing.ts`. Boundary input
 * validation refuses generically (PR-2 / NFR-003) — we never echo the
 * rejected payload into the thrown error message (Constitution VII).
 */

export interface OperatorHandlerDeps {
  signInHandler: SignInHandler;
  /** S4 / T075 — cashier PIN sign-in handler. */
  cashierSignInHandler: CashierSignInHandler;
  signOutHandler: SignOutHandler;
  /** T070b — branch roster handler. */
  rosterHandler: RosterHandler;
  sessionManager: SessionManager;
  inactivityMonitor: InactivityMonitor;
  /**
   * Unused by these handlers since the renderer audit-write channels were
   * removed (a renderer could forge or pre-plant audit rows). Kept only so
   * the existing caller in index.ts still type-checks; drop it when index.ts
   * is next touched.
   */
  auditEmitter: AuditEmitter;
  /** T048 — source of originating_terminal_id (trusted enrichment). */
  pairingStore: PairingStore;
  /** T070 / T071 — takeover confirm and cancel handler. */
  takeoverHandler: TakeoverHandler;
  /** T072 / T073 — PIN reset and unlock handler. */
  pinManagementHandler: PinManagementHandler;
  /** T089 — forced-close of a stuck cashier shift. */
  forcedCloseHandler: ForcedCloseHandler;
  /** T090 — list stuck cashier shifts for manager/admin. */
  stuckShiftsHandler: StuckShiftsHandler;
}

function refuseInvalid(): OperatorRefusal {
  return { kind: 'refused', category: 'invalid_input' };
}

/**
 * True when every named field on the untrusted payload is a non-empty
 * string. Shared shape check for the PIN / takeover / shift-admin requests.
 */
function hasNonEmptyStringFields(v: Record<string, unknown>, fields: string[]): boolean {
  return fields.every((f) => {
    const raw = v[f];
    return typeof raw === 'string' && raw.length > 0;
  });
}

function asManagerAdminRequest(value: unknown): ManagerAdminSignInRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v['kind'] !== 'manager_admin') return null;
  if (typeof v['identifier'] !== 'string' || typeof v['password'] !== 'string') return null;
  return {
    kind: 'manager_admin',
    identifier: v['identifier'],
    password: v['password'],
  };
}

function asCashierRequest(value: unknown): CashierSignInRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v['kind'] !== 'cashier') return null;
  if (!hasNonEmptyStringFields(v, ['cashier_clerk_user_id', 'pin'])) return null;
  // display_name is required but may be empty.
  if (typeof v['display_name'] !== 'string') return null;
  return {
    kind: 'cashier',
    cashier_clerk_user_id: v['cashier_clerk_user_id'] as string,
    pin: v['pin'] as string,
    display_name: v['display_name'],
  };
}

function asConfirmTakeoverRequest(value: unknown): ConfirmTakeoverRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!hasNonEmptyStringFields(v, ['pending_takeover_id'])) return null;
  return { pending_takeover_id: v['pending_takeover_id'] as string };
}

function asCancelTakeoverRequest(value: unknown): CancelTakeoverRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v['pending_takeover_id'] !== 'string') return null;
  return { pending_takeover_id: v['pending_takeover_id'] };
}

function asResetCashierPinRequest(value: unknown): ResetCashierPinRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!hasNonEmptyStringFields(v, ['event_id', 'target_cashier_id', 'new_pin'])) return null;
  return {
    event_id: v['event_id'] as string,
    target_cashier_id: v['target_cashier_id'] as string,
    new_pin: v['new_pin'] as string,
  };
}

function asProvisionCashierPinRequest(value: unknown): ProvisionCashierPinRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!hasNonEmptyStringFields(v, ['event_id', 'target_cashier_id', 'initial_pin'])) return null;
  return {
    event_id: v['event_id'] as string,
    target_cashier_id: v['target_cashier_id'] as string,
    initial_pin: v['initial_pin'] as string,
  };
}

function asUnlockCashierRequest(value: unknown): UnlockCashierRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!hasNonEmptyStringFields(v, ['event_id', 'target_cashier_id'])) return null;
  return {
    event_id: v['event_id'] as string,
    target_cashier_id: v['target_cashier_id'] as string,
  };
}

function isForcedCloseReason(value: unknown): value is ForceCloseShiftRequest['reason'] {
  return typeof value === 'string' && (FORCED_CLOSE_REASONS as readonly string[]).includes(value);
}

/** RT-554 (b): the manager's count: integer minor units, safe, never negative. */
function isCountedCashMinor(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function asForceCloseShiftRequest(value: unknown): ForceCloseShiftRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!hasNonEmptyStringFields(v, ['event_id', 'shift_id'])) return null;
  const reason = v['reason'];
  const counted = v['counted_cash_minor'];
  if (!isForcedCloseReason(reason) || !isCountedCashMinor(counted)) return null;
  const req: ForceCloseShiftRequest = {
    event_id: v['event_id'] as string,
    shift_id: v['shift_id'] as string,
    reason,
    counted_cash_minor: counted,
  };
  if (typeof v['annotation'] === 'string') req.annotation = v['annotation'];
  return req;
}

// ---------------------------------------------------------------------------
// Per-concern registration blocks. Split from one monolithic register
// function; registration order is not significant (distinct channels).
// ---------------------------------------------------------------------------

function registerSignInHandler(ipcMain: IpcMain, deps: OperatorHandlerDeps): void {
  const { signInHandler, cashierSignInHandler } = deps;

  ipcMain.handle(
    OPERATOR_IPC_CHANNELS.SIGN_IN,
    async (_event: IpcMainInvokeEvent, request: unknown): Promise<SignInResponse> => {
      try {
        const cashierReq = asCashierRequest(request);
        if (cashierReq !== null) {
          return await cashierSignInHandler.signIn(cashierReq);
        }
        const managerAdminReq = asManagerAdminRequest(request);
        if (managerAdminReq !== null) {
          return await signInHandler.signIn(managerAdminReq);
        }
        return refuseInvalid();
      } catch (err) {
        // Generic refusal on any unexpected throw. The error MUST NOT
        // surface its message via the bridge (Constitution VII). We
        // never re-throw the underlying error.
        if (err instanceof OperatorRefusalError) {
          return { kind: 'refused', category: err.category };
        }
        return refuseInvalid();
      }
    },
  );
}

function registerSessionHandlers(ipcMain: IpcMain, deps: OperatorHandlerDeps): void {
  const { signOutHandler, sessionManager, inactivityMonitor, cashierSignInHandler, pairingStore } =
    deps;

  ipcMain.handle(OPERATOR_IPC_CHANNELS.SIGN_OUT, async (): Promise<SignOutResponse> => {
    return signOutHandler.signOut();
  });

  ipcMain.handle(
    OPERATOR_IPC_CHANNELS.GET_CURRENT_SESSION,
    (): OperatorSessionBridgeView | null => {
      return sessionManager.getCurrentBridgeView();
    },
  );

  ipcMain.handle(OPERATOR_IPC_CHANNELS.REPORT_ACTIVITY, (): void => {
    inactivityMonitor.reportActivity();
  });

  ipcMain.handle(OPERATOR_IPC_CHANNELS.DISMISS_SHIFT_CLOSED_NOTICE, async (): Promise<void> => {
    try {
      const session = sessionManager.getCurrent();
      if (session === null) return;
      const pairingStatus = await pairingStore.getStatus();
      if (pairingStatus.kind !== 'paired') return;
      await cashierSignInHandler.dismissForcedCloseNotice(
        pairingStatus.tenant_id,
        pairingStatus.branch_id,
        pairingStatus.terminal_id,
        session.operator_id,
      );
    } catch {
      return;
    }
  });
}

function registerRosterHandler(ipcMain: IpcMain, deps: OperatorHandlerDeps): void {
  const { pairingStore, rosterHandler } = deps;

  ipcMain.handle(
    OPERATOR_IPC_CHANNELS.LIST_BRANCH_ROSTER,
    async (): Promise<ListBranchRosterResponse> => {
      // Pre-sign-in roster: sourced from pairing state, not an operator session.
      // The /sign-in route fetches the roster before any operator has signed in.
      // RT-113 P2: the device-authenticated roster takes the store from the
      // paired device itself, so only the paired check remains here.
      const pairingStatus = await pairingStore.getStatus();
      if (pairingStatus.kind !== 'paired') {
        return refuseInvalid();
      }
      return rosterHandler.listRoster();
    },
  );
}

function registerTakeoverHandlers(ipcMain: IpcMain, deps: OperatorHandlerDeps): void {
  const { takeoverHandler } = deps;

  ipcMain.handle(
    OPERATOR_IPC_CHANNELS.TAKEOVER_CONFIRM,
    async (
      _event: IpcMainInvokeEvent,
      request: unknown,
    ): Promise<ConfirmTakeoverResponse | OperatorRefusal> => {
      const req = asConfirmTakeoverRequest(request);
      if (req === null) return refuseInvalid();
      try {
        return await takeoverHandler.confirmTakeover(req);
      } catch {
        return refuseInvalid();
      }
    },
  );

  ipcMain.handle(
    OPERATOR_IPC_CHANNELS.TAKEOVER_CANCEL,
    async (_event: IpcMainInvokeEvent, request: unknown): Promise<CancelTakeoverResponse> => {
      const req = asCancelTakeoverRequest(request);
      if (req === null) return { kind: 'cancelled' };
      return takeoverHandler.cancelTakeover(req);
    },
  );
}

function registerPinManagementHandlers(ipcMain: IpcMain, deps: OperatorHandlerDeps): void {
  const { pinManagementHandler } = deps;

  ipcMain.handle(
    OPERATOR_IPC_CHANNELS.RESET_CASHIER_PIN,
    async (
      _event: IpcMainInvokeEvent,
      request: unknown,
    ): Promise<ResetCashierPinResponse | OperatorRefusal> => {
      const req = asResetCashierPinRequest(request);
      if (req === null) return refuseInvalid();
      try {
        return await pinManagementHandler.resetCashierPin(req);
      } catch {
        return refuseInvalid();
      }
    },
  );

  ipcMain.handle(
    OPERATOR_IPC_CHANNELS.PROVISION_CASHIER_PIN,
    async (
      _event: IpcMainInvokeEvent,
      request: unknown,
    ): Promise<ProvisionCashierPinResponse | OperatorRefusal> => {
      const req = asProvisionCashierPinRequest(request);
      if (req === null) return refuseInvalid();
      try {
        return await pinManagementHandler.provisionCashierPin(req);
      } catch {
        return refuseInvalid();
      }
    },
  );

  ipcMain.handle(
    OPERATOR_IPC_CHANNELS.UNLOCK_CASHIER,
    async (
      _event: IpcMainInvokeEvent,
      request: unknown,
    ): Promise<UnlockCashierResponse | OperatorRefusal> => {
      const req = asUnlockCashierRequest(request);
      if (req === null) return refuseInvalid();
      try {
        return await pinManagementHandler.unlockCashier(req);
      } catch {
        return refuseInvalid();
      }
    },
  );
}

function registerShiftAdminHandlers(ipcMain: IpcMain, deps: OperatorHandlerDeps): void {
  const { forcedCloseHandler, stuckShiftsHandler } = deps;

  ipcMain.handle(
    OPERATOR_IPC_CHANNELS.FORCE_CLOSE_SHIFT,
    async (
      _event: IpcMainInvokeEvent,
      request: unknown,
    ): Promise<ForceCloseShiftResponse | OperatorRefusal> => {
      const req = asForceCloseShiftRequest(request);
      if (req === null) return refuseInvalid();
      try {
        return await forcedCloseHandler.forceCloseShift(req);
      } catch {
        return refuseInvalid();
      }
    },
  );

  ipcMain.handle(
    OPERATOR_IPC_CHANNELS.LIST_STUCK_SHIFTS,
    async (): Promise<ListStuckShiftsResponse> => {
      try {
        return await stuckShiftsHandler.listStuckShifts();
      } catch {
        return refuseInvalid();
      }
    },
  );
}

export function registerOperatorHandlers(ipcMain: IpcMain, deps: OperatorHandlerDeps): void {
  registerSignInHandler(ipcMain, deps);
  registerSessionHandlers(ipcMain, deps);
  registerRosterHandler(ipcMain, deps);
  registerTakeoverHandlers(ipcMain, deps);
  registerPinManagementHandlers(ipcMain, deps);
  registerShiftAdminHandlers(ipcMain, deps);
}
