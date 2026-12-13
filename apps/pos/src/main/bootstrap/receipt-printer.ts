import { randomUUID } from 'node:crypto';
import type { IpcMain } from 'electron';
import type { Logger } from 'pino';
import type { DatabaseHandle } from '../db/client.js';
import type { DrawerKickTransport } from '../drawer/drawer-kick-transport.js';
import { registerPrinterHandlers } from '../ipc/printer.js';
import { resolveSessionScope } from '../operator/resolve-session-scope.js';
import type { SessionManager } from '../operator/session-manager.js';
import type { PairingStore } from '../pairing/store.js';
import { createPrinterService, type PrinterServiceDeps } from '../printer/printer-service.js';
import { bindPrinterSettingRepository } from '../printer/printer-setting-repository.js';
import { createEscposAdapter } from '../receipts/escpos-adapter.js';
import { createOsPrintAdapter } from '../receipts/os-print-adapter.js';
import {
  createDefaultPrintWindow,
  createOsPrintTransport,
  type PrinterInfoLike,
} from '../receipts/os-print-transport.js';
import { createPrintPipeline, type PrintPipeline } from '../receipts/print-pipeline.js';
import { withPrintRefocus, type RefocusWindow } from '../receipts/print-refocus.js';
import { trackPrintPipeline, type PrintActivity } from '../update/print-activity.js';

/** What `registerReceiptPrinter` closes over from the composition root (RT-1219). */
export interface ReceiptPrinterDeps {
  /** The lock-guarded `ipcMain` the `printer.*` handlers are registered on. */
  guardedIpcMain: IpcMain;
  /** The open database handle: the printer choice (migration 0057) and its audit transaction. */
  db: DatabaseHandle;
  mainLogger: Logger;
  /** RT-772: counts every print, so an update never installs mid-print. */
  printActivity: PrintActivity;
  /** The cashier window, read at use time (it is built after the print ports). */
  getMainWindow: () => RefocusWindow | undefined;
  /** The installed OS printers (Electron `getPrintersAsync`). */
  listPrinters: () => Promise<PrinterInfoLike[]>;
  /** The operator session holder: the live session and its lock state. */
  operatorSessionManager: Pick<SessionManager, 'getCurrent'>;
  /** The pairing store: the live terminal id for the session scope. */
  pairingStore: Pick<PairingStore, 'getCurrentTerminalId'>;
  /** Records each printer choice change and test page. */
  auditEmitter: PrinterServiceDeps['audit'];
}

/** The shared receipt ports the sale finalization, returns and sale-history wiring reuse. */
export interface ReceiptPrinterPorts {
  /** The one print pipeline: sale receipt, cash return slip and every reprint. */
  printPipeline: PrintPipeline;
  /** RT-886: the chosen printer queue name, or `undefined` for «Windows default» / no choice. */
  chosenPrinterName: () => string | undefined;
  /** The one drawer port, shared by the sale drawer-kick dispatcher and the return payout. */
  drawerKickTransport: DrawerKickTransport;
}

/**
 * Builds the shared receipt printer and drawer ports and registers the `printer.*` IPC (RT-1219,
 * moved out of `index.ts` unchanged, at the same boot position).
 *
 * 008 §A3 print transports. OS-print path (T200): the REAL `webContents.print` transport is wired —
 * an actual 008 receipt prints through the Windows OS print path on a physically attached printer
 * (e.g. the BIXOLON SRP-330 II from the §A5 bench). The slip is rendered to 80 mm continuous-roll
 * width to match the recorded browser/HTML render-quality smoke. `getPrintersAsync` enumerates the
 * system printers; an unconfigured `deviceName` targets the system default. (Mapping a SPECIFIC
 * queue to the paired terminal is a follow-up: pairing/T094a carries USB vendor/product/com-port
 * ids, NOT the Windows print-queue name.) Verified on the bench by T301; the pure parts are
 * unit-tested in os-print-transport.test.ts.
 *
 * ESC/POS-direct path: still an honest STUB reporting `offline` — that path (node-thermal-printer ↔
 * printer status byte) remains unverified (a5 findings) and is NOT selected. We route to OS-print
 * via `probeEscposSupport: false`, the proven path.
 *
 * RT-886 (RT-839 S1): the operator's receipt printer choice (migration 0057). The OS-print
 * transport reads it on EVERY print, so a change applies without a restart and covers the sale
 * receipt, the return slip and every reprint (they share this one pipeline). No choice, or
 * «Windows default», leaves the device name unset (the Windows default printer). A chosen printer
 * that is not installed fails the print loudly; it never prints elsewhere.
 */
export function registerReceiptPrinter(deps: ReceiptPrinterDeps): ReceiptPrinterPorts {
  const {
    guardedIpcMain,
    db,
    mainLogger,
    printActivity,
    getMainWindow,
    listPrinters,
    operatorSessionManager,
    pairingStore,
    auditEmitter,
  } = deps;

  const printerSettingRepo = bindPrinterSettingRepository(db);
  const chosenPrinterName = (): string | undefined => {
    const choice = printerSettingRepo.get();
    return choice?.source === 'chosen' ? choice.printer_name : undefined;
  };
  // RT-772: every print (receipt, cash return slip, sale-history reprint) is counted here, so an
  // update never installs mid-print.
  const printPipeline = trackPrintPipeline(
    createPrintPipeline({
      escposAdapter: createEscposAdapter({
        transport: {
          write: () => Promise.resolve(),
          pollStatus: () => Promise.resolve('offline' as const),
        },
        statusTimeoutMs: 3000,
      }),
      osPrintAdapter: createOsPrintAdapter({
        // RT-847: a printer driver that opens its own window takes the
        // foreground; give the cashier window its activation back once the
        // print is over (never while a print is still in flight).
        // RT-886: the transport resolves the chosen printer per print, inside
        // the wrapper, so the test page and every receipt get the same refocus.
        print: withPrintRefocus(
          createOsPrintTransport({
            createPrintWindow: createDefaultPrintWindow,
            listPrinters: () => listPrinters(),
            resolveDeviceName: chosenPrinterName,
            logger: mainLogger,
          }),
          { getWindow: getMainWindow, logger: mainLogger },
        ),
      }),
      // Route to the OS-print path: it is the proven transport (the ESC/POS
      // direct path is unverified). The cashier never sees which path ran
      // unless the print fails (path is for audit only — T212).
      probeEscposSupport: () => Promise.resolve(false),
    }),
    printActivity,
  );
  // 008 Slice 4 drawer port, hoisted (RT-15 S4) so the sale drawer-kick
  // dispatcher and the return payout share ONE drawer transport. The real
  // DK1/DK2 transport is the §A3 hardware bring-up (T200), deferred: until
  // then this honest STUB reports `no_drawer_configured`. RT-531 (owner
  // decision 2026-10-15): the cash drawer is optional, and that answer means
  // "this terminal has no drawer" — a cash sale records a `suppressed` drawer
  // row (no notice) and a return payout completes as `no_drawer` (no manual
  // attestation). Never a faked "opened" (PRODUCT.md Principle 3). A real
  // transport that answers `printer_dk_failure` / `os_error` / `timeout` is a
  // configured drawer that failed: it still warns and keeps the attestation.
  const drawerKickTransport: DrawerKickTransport = {
    kick: () => Promise.resolve({ ok: false, failure_reason: 'no_drawer_configured' }),
  };

  // RT-886 — `printer.*`: list the installed printers, read / save the choice,
  // send a test page. Any signed-in role (owner decision, RT-839 comment
  // 13968); the service checks for a live, unlocked session on every call and
  // audits each change and test page. Registered whatever the feature flags,
  // like the print pipeline itself.
  registerPrinterHandlers(guardedIpcMain, {
    service: createPrinterService({
      getSession: () => {
        const scope = resolveSessionScope(
          operatorSessionManager.getCurrent(),
          pairingStore.getCurrentTerminalId(),
        );
        return scope === null
          ? null
          : {
              operator_id: scope.operator_id,
              operator_session_id: scope.operator_session_id,
              tenant_id: scope.tenant_id,
              branch_id: scope.branch_id,
              terminal_id: scope.terminal_id,
            };
      },
      isSessionLocked: () => operatorSessionManager.getCurrent()?.lock_state === 'locked',
      repo: printerSettingRepo,
      listPrinters: () => listPrinters(),
      printer: printPipeline,
      audit: auditEmitter,
      transaction: (fn) => {
        db.transaction(fn)();
      },
      now: () => new Date().toISOString(),
      newEventId: () => randomUUID(),
      logger: mainLogger,
    }),
    logger: mainLogger,
  });

  return { printPipeline, chosenPrinterName, drawerKickTransport };
}
