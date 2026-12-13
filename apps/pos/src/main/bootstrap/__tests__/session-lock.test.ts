import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';
import type { Logger } from 'pino';

const m = vi.hoisted(() => ({
  windows: [] as { webContents: { send: ReturnType<typeof vi.fn> } }[],
  wireSessionStatePush: vi.fn(),
  wireSessionLockAudit: vi.fn(),
  createLockStateReader: vi.fn(),
  OnlineCredentialVerifier: vi.fn(),
  SessionUnlockHandler: vi.fn(),
  CashierPinStatusHandler: vi.fn(),
  ReauthHandler: vi.fn(),
  registerSessionLockHandlers: vi.fn(),
  registerCashierPinStatusHandler: vi.fn(),
  registerReauthHandler: vi.fn(),
}));

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => m.windows } }));
vi.mock('../../operator/session-state-push.js', () => ({
  wireSessionStatePush: m.wireSessionStatePush,
}));
vi.mock('../../operator/session-lock-audit.js', () => ({
  wireSessionLockAudit: m.wireSessionLockAudit,
}));
vi.mock('../../operator/lock-state-reader.js', () => ({
  createLockStateReader: m.createLockStateReader,
}));
vi.mock('../../operator/online-credential-verifier.js', () => ({
  OnlineCredentialVerifier: m.OnlineCredentialVerifier,
}));
vi.mock('../../operator/session-unlock-handler.js', () => ({
  SessionUnlockHandler: m.SessionUnlockHandler,
}));
vi.mock('../../operator/cashier-pin-status.js', () => ({
  CashierPinStatusHandler: m.CashierPinStatusHandler,
}));
vi.mock('../../operator/reauth-handler.js', () => ({ ReauthHandler: m.ReauthHandler }));
vi.mock('../../ipc/session-lock.js', () => ({
  registerSessionLockHandlers: m.registerSessionLockHandlers,
}));
vi.mock('../../ipc/cashier-pin-status.js', () => ({
  registerCashierPinStatusHandler: m.registerCashierPinStatusHandler,
}));
vi.mock('../../ipc/reauth.js', () => ({ registerReauthHandler: m.registerReauthHandler }));

import { registerSessionLock, type SessionLockDeps } from '../session-lock.js';
import { SESSION_LOCK_IPC_CHANNELS } from '../../../shared/operator/channels.js';
import type { SessionStatePushDeps } from '../../operator/session-state-push.js';
import type { SessionLockAuditDeps } from '../../operator/session-lock-audit.js';
import type { LockStateReaderDeps } from '../../operator/lock-state-reader.js';
import type { SessionUnlockHandlerDeps } from '../../operator/session-unlock-handler.js';
import type { CashierPinStatusHandlerDeps } from '../../operator/cashier-pin-status.js';
import type { ReauthHandlerDeps } from '../../operator/reauth-handler.js';

/**
 * RT-1219 — the session lock wiring moved verbatim out of `main/index.ts`. `index.ts` cannot be
 * imported under vitest (it runs `app.whenReady()` at module load), so the moved wiring is pinned
 * here directly: each collaborator is a recording fake, and the test checks what each receives.
 */

afterEach(() => {
  vi.clearAllMocks();
  m.windows.length = 0;
});

/** The first argument the mocked factory or constructor `mock` was first called with. */
function firstArg(mock: { mock: { calls: unknown[][] } }): unknown {
  return mock.mock.calls[0]?.[0];
}

function wire() {
  m.createLockStateReader.mockReturnValue('lock-state-reader');
  const terminalIds = vi.fn(() => 'terminal-1');
  const isDeviceRevoked = vi.fn(() => false);
  const verifyCashierPin = vi.fn(() => Promise.resolve(null));
  const mainLogger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() } as unknown as Logger;
  const deps: SessionLockDeps = {
    guardedIpcMain: { handle: vi.fn() } as unknown as IpcMain,
    db: { marker: 'db' } as unknown as SessionLockDeps['db'],
    operatorSessionManager: {
      marker: 'sessions',
    } as unknown as SessionLockDeps['operatorSessionManager'],
    pairingStore: {
      getCurrentTerminalId: terminalIds,
      getStatus: vi.fn(),
      isDeviceRevoked,
    },
    auditEmitter: { emit: vi.fn() },
    identityExchanger: { marker: 'clerk' } as unknown as SessionLockDeps['identityExchanger'],
    verifyCashierPin,
    operatorJwtHolder: { set: vi.fn() },
    cashierAdmissionClient: { listRoster: vi.fn() },
    mainLogger,
  };
  registerSessionLock(deps);
  return { deps, terminalIds, isDeviceRevoked, verifyCashierPin, mainLogger };
}

describe('registerSessionLock — lock state push and audit', () => {
  it('pushes each session state event to every window', () => {
    const { deps } = wire();
    const push = firstArg(m.wireSessionStatePush) as SessionStatePushDeps;
    expect(push.sessionManager).toBe(deps.operatorSessionManager);
    const a = { webContents: { send: vi.fn() } };
    const b = { webContents: { send: vi.fn() } };
    m.windows.push(a, b);
    const event = { kind: 'locked' } as unknown as Parameters<SessionStatePushDeps['send']>[0];
    push.send(event);
    expect(a.webContents.send).toHaveBeenCalledWith(SESSION_LOCK_IPC_CHANNELS.SESSION_STATE, event);
    expect(b.webContents.send).toHaveBeenCalledWith(SESSION_LOCK_IPC_CHANNELS.SESSION_STATE, event);
  });

  it('logs a failed push by name', () => {
    const { mainLogger } = wire();
    const push = firstArg(m.wireSessionStatePush) as SessionStatePushDeps;
    const err = new Error('boom');
    push.logError?.(err);
    expect(mainLogger.error).toHaveBeenCalledWith({ err }, 'operator.session_state_push:failed');
  });

  it('audits lock changes against the live terminal, with fresh ids', () => {
    const { deps, mainLogger } = wire();
    const audit = firstArg(m.wireSessionLockAudit) as SessionLockAuditDeps;
    expect(audit.sessionManager).toBe(deps.operatorSessionManager);
    expect(audit.auditEmitter).toBe(deps.auditEmitter);
    expect(audit.resolveTerminalId()).toBe('terminal-1');
    expect(audit.uuid()).toMatch(/^[0-9a-f-]{36}$/);
    expect(audit.uuid()).not.toBe(audit.uuid());
    const err = new Error('boom');
    audit.logError?.(err);
    expect(mainLogger.error).toHaveBeenCalledWith({ err }, 'operator.session_lock_audit:failed');
  });

  it('reads the lock state from the database for the live terminal', () => {
    const { deps } = wire();
    const reader = firstArg(m.createLockStateReader) as LockStateReaderDeps;
    expect(reader.db).toBe(deps.db);
    expect(reader.sessionManager).toBe(deps.operatorSessionManager);
    expect(reader.resolveTerminalId()).toBe('terminal-1');
  });
});

describe('registerSessionLock — unlock, cashier PIN status and re-auth IPC', () => {
  it('shares ONE online credential verifier between the unlock and the re-auth', () => {
    const { deps } = wire();
    expect(m.OnlineCredentialVerifier).toHaveBeenCalledTimes(1);
    expect(m.OnlineCredentialVerifier).toHaveBeenCalledWith({ clerk: deps.identityExchanger });
    const verifier = m.OnlineCredentialVerifier.mock.instances[0];
    const unlock = firstArg(m.SessionUnlockHandler) as SessionUnlockHandlerDeps;
    const reauth = firstArg(m.ReauthHandler) as ReauthHandlerDeps;
    expect(unlock.onlineVerifier).toBe(verifier);
    expect(reauth.verifier).toBe(verifier);
  });

  it('registers the unlock handler and the lock-state read on the guarded ipcMain', async () => {
    const { deps, verifyCashierPin, isDeviceRevoked } = wire();
    expect(m.registerSessionLockHandlers).toHaveBeenCalledWith(deps.guardedIpcMain, {
      unlockHandler: m.SessionUnlockHandler.mock.instances[0],
      getLockState: 'lock-state-reader',
    });
    const unlock = firstArg(m.SessionUnlockHandler) as SessionUnlockHandlerDeps;
    expect(unlock.sessionManager).toBe(deps.operatorSessionManager);
    expect(unlock.clerk).toBe(deps.identityExchanger);
    expect(unlock.jwtHolder).toBe(deps.operatorJwtHolder);
    expect(unlock.logger).toBe(deps.mainLogger);
    await expect(unlock.verifyCashierPin('op-1', '1234')).resolves.toBeNull();
    expect(verifyCashierPin).toHaveBeenCalledWith('op-1', '1234');
    isDeviceRevoked.mockReturnValueOnce(true);
    expect(unlock.isDeviceRevoked?.()).toBe(true);
  });

  it('registers the manager-only cashier PIN status on the guarded ipcMain', () => {
    const { deps } = wire();
    const status = firstArg(m.CashierPinStatusHandler) as CashierPinStatusHandlerDeps;
    expect(status).toEqual({
      db: deps.db,
      sessionManager: deps.operatorSessionManager,
      pairingStore: deps.pairingStore,
      cashierAdmissions: deps.cashierAdmissionClient,
      logger: deps.mainLogger,
    });
    expect(m.registerCashierPinStatusHandler).toHaveBeenCalledWith(deps.guardedIpcMain, {
      cashierPinStatusHandler: m.CashierPinStatusHandler.mock.instances[0],
      logger: deps.mainLogger,
    });
  });

  it('registers the re-auth handler on the guarded ipcMain, refusing a revoked device', () => {
    const { deps, isDeviceRevoked } = wire();
    const reauth = firstArg(m.ReauthHandler) as ReauthHandlerDeps;
    expect(reauth.sessionManager).toBe(deps.operatorSessionManager);
    expect(reauth.jwtHolder).toBe(deps.operatorJwtHolder);
    expect(reauth.logger).toBe(deps.mainLogger);
    isDeviceRevoked.mockReturnValueOnce(true);
    expect(reauth.isDeviceRevoked()).toBe(true);
    expect(m.registerReauthHandler).toHaveBeenCalledWith(deps.guardedIpcMain, {
      reauthHandler: m.ReauthHandler.mock.instances[0],
    });
  });

  it('registers in the original order: unlock, cashier PIN status, re-auth', () => {
    wire();
    const order = [
      m.registerSessionLockHandlers.mock.invocationCallOrder[0],
      m.registerCashierPinStatusHandler.mock.invocationCallOrder[0],
      m.registerReauthHandler.mock.invocationCallOrder[0],
    ];
    expect(order).toEqual([...order].sort((a = 0, b = 0) => a - b));
    expect(m.wireSessionStatePush.mock.invocationCallOrder[0]).toBeLessThan(order[0] ?? 0);
  });
});
