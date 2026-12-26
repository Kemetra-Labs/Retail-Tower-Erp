import { statfsSync } from 'node:fs';
import os from 'node:os';

import { BrowserWindow, type Dialog, type IpcMain } from 'electron';
import type { Logger } from 'pino';

import { machineCodeOf, type DatabaseHandle } from '../db/client.js';
import { createSaleQueueReader, readSchemaHead } from '../device-health/heartbeat-facts.js';
import { RELEASE_APP_VERSION } from '../observability/build-identity.js';
import type { SessionManager } from '../operator/session-manager.js';
import type { PairingStore } from '../pairing/store.js';
import { SALE_DISCOUNT_CAPTURE_SUPPORTED } from '../sales-sync/discount-hold.js';
import { createSaleSyncStateRepo } from '../sales-sync/sale-sync-state-repo.js';
import { bindQuarantineUploadStore } from '../quarantine-upload/quarantine-upload-store.js';
import { buildSupportFile, type SupportFacts } from '../support-file/build-support-file.js';
import { saveSupportFile } from '../support-file/save-support-file.js';
import { registerSupportFileHandlers } from '../support-file/support-file-ipc.js';
import type { PairingStatus } from '../../shared/pairing-types.js';

/** The slices of Electron the support file needs (fakes in tests). */
export interface SupportFileElectron {
  app: { getPath(name: 'logs' | 'userData' | 'desktop'): string };
  dialog: Pick<Dialog, 'showSaveDialog'>;
}

const freeDiskBytes = (dir: string): number => {
  const stats = statfsSync(dir);
  return stats.bavail * stats.bsize;
};

/** The facts every till can give, with or without a database. */
function machineFacts(app: SupportFileElectron['app']): SupportFacts {
  return {
    app_version: () => RELEASE_APP_VERSION,
    windows_version: () => `${os.version()} ${os.release()}`,
    free_disk_bytes: () => freeDiskBytes(app.getPath('userData')),
  };
}

/** The Windows save window, on the till window when there is one. */
function savePathChooser(
  electron: SupportFileElectron,
): (defaultName: string) => Promise<string | null> {
  return async (defaultName) => {
    const options: Electron.SaveDialogOptions = {
      title: 'حفظ ملف الدعم',
      defaultPath: `${electron.app.getPath('desktop')}/${defaultName}`,
      filters: [{ name: 'Text', extensions: ['txt'] }],
    };
    // No window yet on the start-failure screen.
    const window = BrowserWindow.getFocusedWindow();
    const answer = await (window
      ? electron.dialog.showSaveDialog(window, options)
      : electron.dialog.showSaveDialog(options));
    return answer.canceled || !answer.filePath ? null : answer.filePath;
  };
}

export interface RegisterSupportFileDeps extends SupportFileElectron {
  guardedIpcMain: IpcMain;
  db: DatabaseHandle;
  mainLogger: Logger;
  operatorSessionManager: Pick<SessionManager, 'getCurrent'>;
  pairingStore: Pick<PairingStore, 'getStatus' | 'getCurrentTerminalId'>;
  chosenPrinterName: () => string | undefined;
  /** The terminal status monitor: its last Backend-Core answer since start. */
  connectionMonitor: { snapshot(): { readonly lastContactAt: string | null } };
}

type Paired = Extract<PairingStatus, { kind: 'paired' }>;

/** Read-only: ids, the database version and the sale-queue counts (RT-1312 readers). */
function databaseFacts(deps: RegisterSupportFileDeps, paired: Paired | null): SupportFacts {
  const { db, pairingStore } = deps;
  const queue = paired
    ? createSaleQueueReader({
        stateRepo: createSaleSyncStateRepo(db),
        tenantId: paired.tenant_id,
        branchId: paired.branch_id,
        currentTerminalId: () => pairingStore.getCurrentTerminalId(),
        discountCaptureSupported: SALE_DISCOUNT_CAPTURE_SUPPORTED,
        readUploadedQuarantine: (scope) => bindQuarantineUploadStore(db).countUploaded(scope),
      })()
    : null;
  return {
    ...machineFacts(deps.app),
    tenant_id: () => paired?.tenant_id ?? null,
    branch_id: () => paired?.branch_id ?? null,
    terminal_id: () => paired?.terminal_id ?? null,
    database_version: () => readSchemaHead(db),
    sales_waiting: () => queue?.pending ?? null,
    sales_refused: () => queue?.deadLetter ?? null,
    sales_held_previous_pairing: () => queue?.heldPreviousPairing ?? null,
    oldest_waiting_sale_at: () => queue?.oldestPendingAt ?? null,
    last_server_contact_at: () => deps.connectionMonitor.snapshot().lastContactAt,
    printer: () => deps.chosenPrinterName() ?? 'windows_default',
  };
}

/** RTV-168 — the manager's «Save support file» on the diagnostics page. */
export function registerSupportFile(deps: RegisterSupportFileDeps): void {
  const isAllowed = (): boolean => {
    const session = deps.operatorSessionManager.getCurrent();
    return (
      session !== null &&
      session.lock_state !== 'locked' &&
      (session.role === 'manager' || session.role === 'admin')
    );
  };
  const build = async (now: Date): Promise<string> => {
    let paired: Paired | null = null;
    try {
      const status = await deps.pairingStore.getStatus();
      paired = status.kind === 'paired' ? status : null;
    } catch (err) {
      deps.mainLogger.warn({ code: machineCodeOf(err) }, 'support_file:pairing_unreadable');
    }
    return buildSupportFile({
      facts: databaseFacts(deps, paired),
      logsDir: deps.app.getPath('logs'),
      now,
    });
  };
  const { guardedIpcMain } = deps;
  registerSupportFileHandlers(guardedIpcMain, {
    isAllowed,
    save: () =>
      saveSupportFile({
        choosePath: savePathChooser(deps),
        build,
        stillAllowed: isAllowed,
        now: () => new Date(),
      }),
    logger: deps.mainLogger,
  });
}

/**
 * The start-failure screen's copy of the action: no database and no session, so
 * the machine facts, the failure class and the filtered logs only.
 */
export function saveStartupSupportFile(
  electron: SupportFileElectron,
  failure: string,
): ReturnType<typeof saveSupportFile> {
  return saveSupportFile({
    choosePath: savePathChooser(electron),
    build: (now) =>
      buildSupportFile({
        facts: { ...machineFacts(electron.app), startup_failure: () => failure },
        logsDir: electron.app.getPath('logs'),
        now,
      }),
    now: () => new Date(),
  });
}
