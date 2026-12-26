/**
 * RT-17 slice 4 part 1 — `shiftCashup:*` IPC registration (§A4 bridge
 * security).
 *
 * `registerShiftCashupIpc` is the flag gate: with
 * `POS_PULSE_FEATURE_SHIFT_CASHUP` off (default) it registers nothing. With
 * it on, it composes the service, the manager PIN store and enrolment, and
 * their bridge, registers its handlers on the lock-guarded `ipcMain`,
 * and subscribes the manager record refresh to session starts (review round 1
 * P2-1: an online manager / admin sign-in renews that manager's record on
 * this terminal). None of the channels is on the locked-session allowlist, so
 * each is refused while the session is locked; the service re-reads the flag
 * and checks the session on every call.
 *
 * The renderer is untrusted input. Each request is validated here before the
 * bridge runs, and anything outside the closed shape is `invalid_input`:
 *
 *   • `open`: exactly `{ openingFloatMinor, heldCashExcluded? }`, a safe
 *     integer ≥ 0 and an optional boolean (RTV-100);
 *   • `payIn` / `payOut`: exactly `{ amountMinor, reasonCode, note? }` — a
 *     safe integer ≥ 1, a reason in the contract's closed set, and an
 *     optional note of 1–200 characters with no control character (an
 *     undefined note is no note);
 *   • `close`: exactly `{ countedCashMinor, approver? }` — a safe integer
 *     ≥ 0 and, optionally, `approver: { managerRef, managerPin }` exactly: an
 *     opaque lower-case UUID handle (from `listEnrolledManagers`, never a
 *     users.id) and a PIN of 6–8 ASCII digits (part 2, owner approval 10943;
 *     review round 1). No approver id, close kind or anything else;
 *   • `status` / `listEnrolledManagers`: no payload (undefined or `{}`);
 *   • `enrollManagerPin`: exactly `{ managerPin, currentPin? }`, each 6–8
 *     ASCII digits (an undefined current PIN is none);
 *   • `abandonCount` (RT-1003): exactly `{ countedCashMinor }`, a safe
 *     integer ≥ 0 — the blind count the cashier walked away from. No actor,
 *     shift, attempt id, time or outcome: main records it as `abandoned`.
 *
 * No operator, user id, scope, currency, id, time or key can be smuggled in:
 * main derives them all.
 */
import { randomUUID } from 'node:crypto';
import type { IpcMain } from 'electron';

import { SHIFT_CASHUP_IPC_CHANNELS } from '../../shared/shift-cashup/channels.js';
import {
  MANAGER_PIN_PATTERN,
  MANAGER_REF_PATTERN,
  SHIFT_MOVEMENT_REASON_CODES,
  SHIFT_NOTE_MAX_LENGTH,
  type ShiftAbandonCountRequest,
  type ShiftCashupBridgeAPI,
  type ShiftCloseApprover,
  type ShiftCloseRequest,
  type ShiftManagerPinEnrollRequest,
  type ShiftManagerPinRevokeRequest,
  type ShiftMovementReasonCode,
  type ShiftMovementRequest,
  type ShiftOpenRequest,
  type ShiftSlipRequest,
  type UnresolvedReturnCounts,
} from '../../shared/shift-cashup/types.js';
import { AuditEmitter } from '../audit/audit-emitter.js';
import { bindAuditEventsStoreDb } from '../audit/audit-events-store.js';
import type { TillDrawerTransport } from '../drawer/drawer-kick-transport.js';
import { createShiftDrawer } from '../drawer/shift-drawer.js';
import type { PrintPipeline } from '../receipts/print-pipeline.js';
import { createShiftSlipService } from '../shift-cashup/shift-slip-service.js';
import {
  composeShiftCashupService,
  type ComposeShiftCashupServiceDeps,
} from '../shift-cashup/compose-shift-cashup.js';
import {
  createShiftCashupBridge,
  type ShiftCashupBridgeDeps,
  type ShiftCashupBridgeLogger,
} from '../shift-cashup/shift-cashup-bridge.js';
import {
  createManagerOnlineRefresh,
  createManagerPinEnrollment,
  type ManagerOnlineRefreshDeps,
  type ManagerPinEnrollmentDeps,
} from '../operator/manager-pin-enrollment.js';
import {
  createManagerPinStore,
  type ManagerCredentialEvent,
  type ManagerPinStore,
} from '../operator/manager-pin-store.js';
import type { OperatorSessionRecord } from '../operator/session-manager.js';
import type { SafeStorageLike } from '../secrets/safe-storage.js';
import { closed } from './validation.js';

const INVALID = { kind: 'refused', reason: 'invalid_input' } as const;
const PRINTABLE = /^[^\p{Cc}]+$/u;

const OPEN_KEYS = ['openingFloatMinor', 'heldCashExcluded'] as const;
const MOVEMENT_KEYS = ['amountMinor', 'reasonCode', 'note'] as const;
const CLOSE_KEYS = ['countedCashMinor', 'approver'] as const;
const ABANDON_KEYS = ['countedCashMinor'] as const;
const APPROVER_KEYS = ['managerRef', 'managerPin'] as const;
const ENROL_KEYS = ['managerPin', 'currentPin'] as const;
const REVOKE_KEYS = ['managerRef'] as const;

/** A safe integer of minor units, at least `min`. */
function isMinorFrom(value: unknown, min: 0 | 1): value is number {
  return Number.isSafeInteger(value) && (value as number) >= min;
}

function isReasonCode(value: unknown): value is ShiftMovementReasonCode {
  return (SHIFT_MOVEMENT_REASON_CODES as readonly unknown[]).includes(value);
}

function isNote(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return value.length <= SHIFT_NOTE_MAX_LENGTH && PRINTABLE.test(value);
}

/** `{ note }` when a valid note was given, `{}` when none, null when invalid. */
function readNote(value: unknown): { note?: string } | null {
  if (value === undefined) return {};
  return isNote(value) ? { note: value } : null;
}

/** `{ openingFloatMinor, heldCashExcluded? }` exactly, or null. */
export function readOpenRequest(value: unknown): ShiftOpenRequest | null {
  if (!closed(value, OPEN_KEYS)) return null;
  const { openingFloatMinor, heldCashExcluded } = value;
  if (!isMinorFrom(openingFloatMinor, 0)) return null;
  if (heldCashExcluded === undefined) return { openingFloatMinor };
  if (typeof heldCashExcluded !== 'boolean') return null;
  return { openingFloatMinor, heldCashExcluded };
}

/** A positive amount and a known reason, with `note` (already read), or null. */
function movementWith(
  value: Record<string, unknown>,
  note: { note?: string },
): ShiftMovementRequest | null {
  const { amountMinor, reasonCode } = value;
  if (!isMinorFrom(amountMinor, 1)) return null;
  return isReasonCode(reasonCode) ? { amountMinor, reasonCode, ...note } : null;
}

/** `{ amountMinor, reasonCode, note? }` exactly, or null. */
export function readMovementRequest(value: unknown): ShiftMovementRequest | null {
  if (!closed(value, MOVEMENT_KEYS)) return null;
  const note = readNote(value['note']);
  return note === null ? null : movementWith(value, note);
}

function isManagerPin(value: unknown): value is string {
  return typeof value === 'string' && MANAGER_PIN_PATTERN.test(value);
}

function isManagerRef(value: unknown): value is string {
  return typeof value === 'string' && MANAGER_REF_PATTERN.test(value);
}

/** `{ managerRef, managerPin }` exactly, or null. */
function readCloseApprover(value: unknown): ShiftCloseApprover | null {
  if (!closed(value, APPROVER_KEYS)) return null;
  const { managerRef, managerPin } = value;
  return isManagerRef(managerRef) && isManagerPin(managerPin) ? { managerRef, managerPin } : null;
}

/** `{ approver }` when a valid one was given, `{}` when none, null when invalid. */
function readApprover(value: unknown): { approver?: ShiftCloseApprover } | null {
  if (value === undefined) return {};
  const approver = readCloseApprover(value);
  return approver === null ? null : { approver };
}

/** `{ countedCashMinor, approver? }` exactly, or null. */
export function readCloseRequest(value: unknown): ShiftCloseRequest | null {
  if (!closed(value, CLOSE_KEYS)) return null;
  const { countedCashMinor } = value;
  const approver = readApprover(value['approver']);
  if (approver === null || !isMinorFrom(countedCashMinor, 0)) return null;
  return { countedCashMinor, ...approver };
}

/** RT-1003: `{ countedCashMinor }` exactly, or null. */
export function readAbandonCountRequest(value: unknown): ShiftAbandonCountRequest | null {
  if (!closed(value, ABANDON_KEYS)) return null;
  const { countedCashMinor } = value;
  return isMinorFrom(countedCashMinor, 0) ? { countedCashMinor } : null;
}

/** `{ managerPin, currentPin? }` exactly, or null. */
export function readEnrollRequest(value: unknown): ShiftManagerPinEnrollRequest | null {
  if (!closed(value, ENROL_KEYS)) return null;
  const { managerPin, currentPin } = value;
  if (!isManagerPin(managerPin)) return null;
  if (currentPin === undefined) return { managerPin };
  return isManagerPin(currentPin) ? { managerPin, currentPin } : null;
}

/** RT-438: `{}` (the manager's own) or `{ managerRef }` exactly, or null. */
export function readRevokeRequest(value: unknown): ShiftManagerPinRevokeRequest | null {
  if (!closed(value, REVOKE_KEYS)) return null;
  const { managerRef } = value;
  if (managerRef === undefined) return {};
  return isManagerRef(managerRef) ? { managerRef } : null;
}

/** RTV-155: `{ kind: 'movement', movementId }` or `{ kind: 'close', reprint? }` exactly, or null. */
export function readSlipRequest(value: unknown): ShiftSlipRequest | null {
  if (closed(value, ['kind', 'movementId']) && value['kind'] === 'movement') {
    const { movementId } = value;
    return isManagerRef(movementId) ? { kind: 'movement', movementId } : null;
  }
  return readCloseSlipRequest(value);
}

function readCloseSlipRequest(value: unknown): ShiftSlipRequest | null {
  if (closed(value, ['kind', 'shiftId']) && value['shiftId'] !== undefined) {
    const { shiftId } = value;
    return value['kind'] === 'close' && isManagerRef(shiftId) ? { kind: 'close', shiftId } : null;
  }
  if (!closed(value, ['kind', 'reprint']) || value['kind'] !== 'close') return null;
  const { reprint } = value;
  if (reprint === undefined) return { kind: 'close' };
  return typeof reprint === 'boolean' ? { kind: 'close', reprint } : null;
}

/** `status` and `listEnrolledManagers` accept no payload (undefined or `{}`). */
function isEmptyPayload(value: unknown): boolean {
  return value === undefined || closed(value, []);
}

/** Validates the request with `read`, then hands it to `run`. */
function validated<R>(read: (value: unknown) => R | null, run: (req: R) => Promise<unknown>) {
  return (_event: unknown, request: unknown): Promise<unknown> | typeof INVALID => {
    const req = read(request);
    return req === null ? INVALID : run(req);
  };
}

export interface ShiftCashupIpcDeps {
  readonly bridge: ShiftCashupBridgeAPI;
}

export function registerShiftCashupHandlers(ipcMain: IpcMain, deps: ShiftCashupIpcDeps): void {
  const { bridge } = deps;
  const {
    OPEN,
    PAY_IN,
    PAY_OUT,
    CLOSE,
    STATUS,
    ENROLL_MANAGER_PIN,
    LIST_ENROLLED_MANAGERS,
    REVOKE_MANAGER_PIN,
    ABANDON_COUNT,
    OPEN_COUNT_DRAWER,
    PRINT_SLIP,
  } = SHIFT_CASHUP_IPC_CHANNELS;
  ipcMain.handle(OPEN_COUNT_DRAWER, (_event, request: unknown) =>
    isEmptyPayload(request) ? bridge.openCountDrawer() : INVALID,
  );
  ipcMain.handle(
    PRINT_SLIP,
    validated(readSlipRequest, (req) => bridge.printSlip(req)),
  );
  ipcMain.handle(
    OPEN,
    validated(readOpenRequest, (req) => bridge.open(req)),
  );
  ipcMain.handle(
    PAY_IN,
    validated(readMovementRequest, (req) => bridge.payIn(req)),
  );
  ipcMain.handle(
    PAY_OUT,
    validated(readMovementRequest, (req) => bridge.payOut(req)),
  );
  ipcMain.handle(
    CLOSE,
    validated(readCloseRequest, (req) => bridge.close(req)),
  );
  ipcMain.handle(STATUS, (_event, request: unknown) =>
    isEmptyPayload(request) ? bridge.status() : INVALID,
  );
  ipcMain.handle(
    ENROLL_MANAGER_PIN,
    validated(readEnrollRequest, (req) => bridge.enrollManagerPin(req)),
  );
  ipcMain.handle(LIST_ENROLLED_MANAGERS, (_event, request: unknown) =>
    isEmptyPayload(request) ? bridge.listEnrolledManagers() : INVALID,
  );
  ipcMain.handle(
    REVOKE_MANAGER_PIN,
    validated(readRevokeRequest, (req) => bridge.revokeManagerPin(req)),
  );
  ipcMain.handle(
    ABANDON_COUNT,
    validated(readAbandonCountRequest, (req) => bridge.abandonCount(req)),
  );
}

export interface RegisterShiftCashupIpcDeps
  extends
    Omit<ComposeShiftCashupServiceDeps, 'managerPins' | 'getManager'>,
    Pick<ManagerPinEnrollmentDeps, 'getManager'>,
    Pick<ManagerOnlineRefreshDeps, 'currentTerminalId'> {
  /** `POS_PULSE_FEATURE_SHIFT_CASHUP` at boot. */
  enabled: boolean;
  /** The lock-guarded `ipcMain`. */
  ipcMain: IpcMain;
  /** Seals the manager PIN hashes at rest (DPAPI on Windows). */
  safeStorage: SafeStorageLike;
  /** `OperatorSessionManager.onStarted`: called with each new session. */
  onSessionStarted: (listener: (record: OperatorSessionRecord) => void) => void;
  logger: ShiftCashupBridgeLogger;
  /** RT-388: the bounded policy refresh the bridge awaits before an open. */
  beforeOpen?: () => Promise<void>;
  /** RT-438: manager PIN lifecycle facts, for the audit trail. */
  onManagerCredentialEvent?: (event: ManagerCredentialEvent) => void;
  /**
   * RT-443: the terminal's one manager PIN store, shared with the approval
   * service so every attempt on a record is serialised in one queue. When
   * omitted (tests), one is created here.
   */
  managerPins?: ManagerPinStore;
  /** RT-1498 S7: this terminal's unresolved returns, for the close answer's warning. */
  unresolvedReturns?: () => UnresolvedReturnCounts;
  /** RTV-154: the receipt printer's drawer and this till's setting. */
  drawerTransport?: TillDrawerTransport;
  /** RTV-155: the signed-in operator's display name, for the slips. */
  displayName?: () => string | undefined;
  /** RTV-155: the one print pipeline, for the shift slips. */
  printPipeline?: Pick<PrintPipeline, 'printRendered'>;
  /** RT-1498 S7: records those counts in the POS-local audit after the close commits. */
  recordUnresolvedReturns?: ShiftCashupBridgeDeps['recordUnresolvedReturns'];
}

/** RTV-154 / RTV-155: the drawer for shift work and the slips, when composed with them. */
function shiftPaper(
  deps: RegisterShiftCashupIpcDeps,
): Pick<ShiftCashupBridgeDeps, 'drawer' | 'slips'> {
  const actor = () => {
    const session = deps.getSession();
    return session === null || deps.isSessionLocked() ? null : session;
  };
  const { drawerTransport, printPipeline } = deps;
  const audit = new AuditEmitter(bindAuditEventsStoreDb(deps.db));
  return {
    ...(drawerTransport === undefined
      ? {}
      : {
          drawer: createShiftDrawer({
            db: deps.db,
            transport: drawerTransport,
            hasDrawer: () => drawerTransport.hasDrawer?.() ?? false,
            actor,
            audit: (event) => {
              audit.emit(event);
            },
            now: deps.now,
            newEventId: () => randomUUID(),
            logger: deps.logger,
          }),
        }),
    ...(printPipeline === undefined
      ? {}
      : {
          slips: createShiftSlipService({
            db: deps.db,
            printer: printPipeline,
            session: () => {
              const session = deps.getSession();
              if (session === null) return null;
              const managerId = deps.getManager()?.userId;
              return {
                tenant_id: session.tenant_id,
                branch_id: session.branch_id,
                terminal_id: session.terminal_id,
                userIds: [session.user_id, managerId].filter((id) => id !== undefined),
                displayName: deps.displayName?.() ?? '',
              };
            },
            isSessionLocked: deps.isSessionLocked,
            now: deps.now,
            logger: deps.logger,
          }),
        }),
  };
}

/** The flag gate (see the module header). */
export function registerShiftCashupIpc(deps: RegisterShiftCashupIpcDeps): void {
  if (!deps.enabled) return;
  const managerPins =
    deps.managerPins ??
    createManagerPinStore({
      db: deps.db,
      safeStorage: deps.safeStorage,
      ...(deps.onManagerCredentialEvent === undefined
        ? {}
        : { onEvent: deps.onManagerCredentialEvent }),
    });
  const service = composeShiftCashupService({ ...deps, managerPins });
  const enrollment = createManagerPinEnrollment({ ...deps, store: managerPins });
  const bridge = createShiftCashupBridge({
    service,
    ...shiftPaper(deps),
    enrollment,
    logger: deps.logger,
    ...(deps.beforeOpen === undefined ? {} : { beforeOpen: deps.beforeOpen }),
    ...(deps.unresolvedReturns === undefined ? {} : { unresolvedReturns: deps.unresolvedReturns }),
    ...(deps.recordUnresolvedReturns === undefined
      ? {}
      : { recordUnresolvedReturns: deps.recordUnresolvedReturns }),
  });
  registerShiftCashupHandlers(deps.ipcMain, { bridge });
  deps.onSessionStarted(
    createManagerOnlineRefresh({ store: managerPins, currentTerminalId: deps.currentTerminalId }),
  );
}
