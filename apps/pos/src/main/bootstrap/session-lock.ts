import { randomUUID } from 'node:crypto';
import { BrowserWindow, type IpcMain } from 'electron';
import type { Logger } from 'pino';
import { SESSION_LOCK_IPC_CHANNELS } from '../../shared/operator/channels.js';
import type { DatabaseHandle } from '../db/client.js';
import { registerCashierPinStatusHandler } from '../ipc/cashier-pin-status.js';
import { registerReauthHandler } from '../ipc/reauth.js';
import { registerSessionLockHandlers } from '../ipc/session-lock.js';
import { CashierPinStatusHandler } from '../operator/cashier-pin-status.js';
import type { CashierAdmissionClient } from '../operator/cashier-admission-client.js';
import type { JwtHolder } from '../operator/jwt-holder.js';
import { createLockStateReader } from '../operator/lock-state-reader.js';
import { OnlineCredentialVerifier } from '../operator/online-credential-verifier.js';
import type { OperatorExchanger } from '../operator/operator-exchanger.js';
import { ReauthHandler } from '../operator/reauth-handler.js';
import { wireSessionLockAudit, type SessionLockAuditDeps } from '../operator/session-lock-audit.js';
import type { SessionManager } from '../operator/session-manager.js';
import { wireSessionStatePush } from '../operator/session-state-push.js';
import {
  SessionUnlockHandler,
  type SessionUnlockHandlerDeps,
} from '../operator/session-unlock-handler.js';
import type { DeviceRevocationStore, PairingStore } from '../pairing/store.js';

/** What `registerSessionLock` closes over from the composition root (RT-1219). */
export interface SessionLockDeps {
  /** The lock-guarded `ipcMain` the unlock, cashier PIN status and re-auth handlers go on. */
  guardedIpcMain: IpcMain;
  /** The open database handle: the lock-state read and the cashier PIN rows. */
  db: DatabaseHandle;
  /** The operator session holder: its lock state, lock changes and the live session. */
  operatorSessionManager: SessionManager;
  /** The pairing store: the live terminal id, the paired scope and the RT-215 revocation flag. */
  pairingStore: Pick<PairingStore, 'getCurrentTerminalId' | 'getStatus'> &
    Pick<DeviceRevocationStore, 'isDeviceRevoked'>;
  /** Records each lock and unlock. */
  auditEmitter: SessionLockAuditDeps['auditEmitter'];
  /** The provider credential exchange, shared with sign-in. */
  identityExchanger: OperatorExchanger;
  /** The 004 local PIN check for this terminal's cashier (the cashier sign-in handler's). */
  verifyCashierPin: SessionUnlockHandlerDeps['verifyCashierPin'];
  /** Where the online unlock and the re-auth keep the fresh provider JWT. */
  operatorJwtHolder: Pick<JwtHolder, 'set'>;
  /** The device-authenticated cashier roster (Manager → Cashiers). */
  cashierAdmissionClient: Pick<CashierAdmissionClient, 'listRoster'>;
  mainLogger: Logger;
}

/**
 * Wires the RT-117 (RT-116 S1) inactivity lock of the existing session — the state push (state
 * only), the lock audit, the same-operator unlock and lock-state read (lock allowlist) — plus the
 * RT-424 cashier PIN status and the RT-358 in-place re-auth (RT-1219, moved out of `index.ts`
 * unchanged, at the same boot position).
 */
export function registerSessionLock(deps: SessionLockDeps): void {
  const {
    guardedIpcMain,
    db,
    operatorSessionManager,
    pairingStore,
    auditEmitter,
    identityExchanger,
    verifyCashierPin,
    operatorJwtHolder,
    cashierAdmissionClient,
    mainLogger,
  } = deps;

  wireSessionStatePush({
    sessionManager: operatorSessionManager,
    send: (event) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send(SESSION_LOCK_IPC_CHANNELS.SESSION_STATE, event);
      }
    },
    logError: (err) => {
      mainLogger.error({ err }, 'operator.session_state_push:failed');
    },
  });
  wireSessionLockAudit({
    sessionManager: operatorSessionManager,
    auditEmitter,
    resolveTerminalId: () => pairingStore.getCurrentTerminalId(),
    uuid: () => randomUUID(),
    logError: (err) => {
      mainLogger.error({ err }, 'operator.session_lock_audit:failed');
    },
  });
  const getOperatorLockState = createLockStateReader({
    db,
    sessionManager: operatorSessionManager,
    resolveTerminalId: () => pairingStore.getCurrentTerminalId(),
  });
  // RT-358 (RT-247 D-A1) — ONE online credential check for the manager
  // online unlock and the in-place re-auth: one lockout, one in-flight gate.
  const onlineCredentialVerifier = new OnlineCredentialVerifier({ clerk: identityExchanger });
  registerSessionLockHandlers(guardedIpcMain, {
    unlockHandler: new SessionUnlockHandler({
      sessionManager: operatorSessionManager,
      verifyCashierPin: (operator_id, pin) => verifyCashierPin(operator_id, pin),
      clerk: identityExchanger,
      onlineVerifier: onlineCredentialVerifier,
      // Q2 = yes: the online unlock keeps its fresh JWT (with the one-shot mark).
      jwtHolder: operatorJwtHolder,
      isDeviceRevoked: () => pairingStore.isDeviceRevoked(),
      logger: mainLogger,
    }),
    getLockState: getOperatorLockState,
  });
  // RT-424 (RT-251 doc 19 §2) — manager-only cashier PIN status for
  // Manager → Cashiers. Device roster + this terminal's PIN rows; read-only.
  registerCashierPinStatusHandler(guardedIpcMain, {
    cashierPinStatusHandler: new CashierPinStatusHandler({
      db,
      sessionManager: operatorSessionManager,
      pairingStore,
      cashierAdmissions: cashierAdmissionClient,
      logger: mainLogger,
    }),
    logger: mainLogger,
  });
  registerReauthHandler(guardedIpcMain, {
    reauthHandler: new ReauthHandler({
      sessionManager: operatorSessionManager,
      verifier: onlineCredentialVerifier,
      jwtHolder: operatorJwtHolder,
      isDeviceRevoked: () => pairingStore.isDeviceRevoked(),
      logger: mainLogger,
    }),
  });
}
