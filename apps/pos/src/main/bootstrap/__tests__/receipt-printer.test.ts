import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';
import type { Logger } from 'pino';

const m = vi.hoisted(() => ({
  repo: { get: vi.fn(), set: vi.fn() },
  bindPrinterSettingRepository: vi.fn(),
  createEscposAdapter: vi.fn(),
  createOsPrintAdapter: vi.fn(),
  createOsPrintTransport: vi.fn(),
  createDefaultPrintWindow: vi.fn(),
  withPrintRefocus: vi.fn(),
  createPrintPipeline: vi.fn(),
  registerPrinterHandlers: vi.fn(),
  createPrinterService: vi.fn(),
  resolveSessionScope: vi.fn(),
  drawerRepo: { hasDrawer: vi.fn(() => false), set: vi.fn() },
  bindDrawerSettingRepository: vi.fn(),
  createDrawerSettingsService: vi.fn(),
}));

vi.mock('../../drawer/drawer-setting-repository.js', () => ({
  bindDrawerSettingRepository: m.bindDrawerSettingRepository,
}));
vi.mock('../../drawer/drawer-settings-service.js', () => ({
  createDrawerSettingsService: m.createDrawerSettingsService,
}));

vi.mock('../../printer/printer-setting-repository.js', () => ({
  bindPrinterSettingRepository: m.bindPrinterSettingRepository,
}));
vi.mock('../../receipts/escpos-adapter.js', () => ({ createEscposAdapter: m.createEscposAdapter }));
vi.mock('../../receipts/os-print-adapter.js', () => ({
  createOsPrintAdapter: m.createOsPrintAdapter,
}));
vi.mock('../../receipts/os-print-transport.js', () => ({
  createOsPrintTransport: m.createOsPrintTransport,
  createDefaultPrintWindow: m.createDefaultPrintWindow,
}));
vi.mock('../../receipts/print-refocus.js', () => ({ withPrintRefocus: m.withPrintRefocus }));
vi.mock('../../receipts/print-pipeline.js', () => ({ createPrintPipeline: m.createPrintPipeline }));
vi.mock('../../ipc/printer.js', () => ({ registerPrinterHandlers: m.registerPrinterHandlers }));
vi.mock('../../printer/printer-service.js', () => ({
  createPrinterService: m.createPrinterService,
}));
vi.mock('../../operator/resolve-session-scope.js', () => ({
  resolveSessionScope: m.resolveSessionScope,
}));

import { registerReceiptPrinter, type ReceiptPrinterDeps } from '../receipt-printer.js';
import { createPrintActivity } from '../../update/print-activity.js';
import type { EscposAdapterConfig } from '../../receipts/escpos-adapter.js';
import type { OsPrintTransportConfig } from '../../receipts/os-print-transport.js';
import type { PrintPipelineDependencies } from '../../receipts/print-pipeline.js';
import type { PrintRefocusConfig } from '../../receipts/print-refocus.js';
import type { PrinterServiceDeps } from '../../printer/printer-service.js';
import type { DrawerSettingsServiceDeps } from '../../drawer/drawer-settings-service.js';

/**
 * RT-1219 — the receipt printer + drawer wiring moved verbatim out of `main/index.ts`.
 * `index.ts` cannot be imported under vitest (it runs `app.whenReady()` at module load), so the
 * moved wiring is pinned here directly: each collaborator is a recording fake, and the test checks
 * what each one receives and the ports handed back to the composition root.
 */

afterEach(() => {
  vi.clearAllMocks();
});

const SCOPE = {
  operator_id: 'op-1',
  operator_session_id: 'sess-1',
  tenant_id: 'tenant-1',
  branch_id: 'branch-1',
  terminal_id: 'terminal-1',
};

function wire() {
  const innerPipeline = {
    render: vi.fn(() => Promise.resolve({ html: '<p/>' })),
    printRendered: vi.fn(() => Promise.resolve({ ok: true })),
  };
  m.bindPrinterSettingRepository.mockReturnValue(m.repo);
  m.createEscposAdapter.mockReturnValue('escpos-adapter');
  m.createOsPrintTransport.mockReturnValue('os-transport');
  m.withPrintRefocus.mockReturnValue('refocused-print');
  m.createOsPrintAdapter.mockReturnValue('os-adapter');
  m.createPrintPipeline.mockReturnValue(innerPipeline);
  m.createPrinterService.mockReturnValue('printer-service');
  m.bindDrawerSettingRepository.mockReturnValue(m.drawerRepo);
  m.createDrawerSettingsService.mockReturnValue('drawer-service');

  const runInTransaction = vi.fn();
  const db = {
    transaction: vi.fn((fn: () => void) => () => {
      runInTransaction(fn);
    }),
  };
  const getCurrent = vi.fn<() => unknown>(() => ({ lock_state: 'unlocked' }));
  const getCurrentTerminalId = vi.fn(() => 'terminal-1');
  const printers = [{ name: 'BIXOLON SRP-330II', isDefault: true }];
  const listPrinters = vi.fn(() => Promise.resolve(printers));
  const mainWindow = { marker: 'cashier-window' };
  const printActivity = createPrintActivity();
  const guardedIpcMain = { handle: vi.fn() } as unknown as IpcMain;
  const mainLogger = { info: vi.fn(), warn: vi.fn() } as unknown as Logger;
  const auditEmitter = { emit: vi.fn() };

  const deps: ReceiptPrinterDeps = {
    guardedIpcMain,
    db: db as unknown as ReceiptPrinterDeps['db'],
    mainLogger,
    printActivity,
    getMainWindow: () => mainWindow as unknown as ReturnType<ReceiptPrinterDeps['getMainWindow']>,
    listPrinters,
    operatorSessionManager: {
      getCurrent:
        getCurrent as unknown as ReceiptPrinterDeps['operatorSessionManager']['getCurrent'],
    },
    pairingStore: { getCurrentTerminalId },
    auditEmitter,
  };
  const ports = registerReceiptPrinter(deps);
  return {
    deps,
    ports,
    db,
    runInTransaction,
    innerPipeline,
    getCurrent,
    getCurrentTerminalId,
    listPrinters,
    printers,
    mainWindow,
    printActivity,
  };
}

/** The first argument the mocked factory `mock` was first called with. */
function firstArg(mock: { mock: { calls: unknown[][] } }): unknown {
  return mock.mock.calls[0]?.[0];
}

/** The deps object `createPrinterService` received. */
function serviceDeps(): PrinterServiceDeps {
  return firstArg(m.createPrinterService) as PrinterServiceDeps;
}

describe('registerReceiptPrinter — printer choice', () => {
  it('binds the printer setting repository to the database once', () => {
    const { db } = wire();
    expect(m.bindPrinterSettingRepository).toHaveBeenCalledTimes(1);
    expect(m.bindPrinterSettingRepository).toHaveBeenCalledWith(db);
  });

  it('resolves the chosen queue name, and nothing for «Windows default» or no choice', () => {
    const { ports } = wire();
    m.repo.get.mockReturnValueOnce({ source: 'chosen', printer_name: 'Front till' });
    expect(ports.chosenPrinterName()).toBe('Front till');
    m.repo.get.mockReturnValueOnce({ source: 'os_default' });
    expect(ports.chosenPrinterName()).toBeUndefined();
    m.repo.get.mockReturnValueOnce(null);
    expect(ports.chosenPrinterName()).toBeUndefined();
  });
});

describe('registerReceiptPrinter — print pipeline', () => {
  it('routes to the OS-print path and never probes ESC/POS', async () => {
    wire();
    const pipelineDeps = firstArg(m.createPrintPipeline) as PrintPipelineDependencies;
    expect(pipelineDeps.escposAdapter).toBe('escpos-adapter');
    expect(pipelineDeps.osPrintAdapter).toBe('os-adapter');
    await expect(pipelineDeps.probeEscposSupport()).resolves.toBe(false);
  });

  it('keeps the ESC/POS adapter an honest offline stub', async () => {
    wire();
    const escpos = firstArg(m.createEscposAdapter) as EscposAdapterConfig;
    expect(escpos.statusTimeoutMs).toBe(3000);
    await expect(escpos.transport.write(new Uint8Array())).resolves.toBeUndefined();
    await expect(escpos.transport.pollStatus()).resolves.toBe('offline');
  });

  it('builds the OS-print transport on the chosen printer, wrapped in the window refocus', async () => {
    const { ports, listPrinters, printers, mainWindow, deps } = wire();
    const transport = firstArg(m.createOsPrintTransport) as OsPrintTransportConfig;
    expect(transport.createPrintWindow).toBe(m.createDefaultPrintWindow);
    expect(transport.resolveDeviceName).toBe(ports.chosenPrinterName);
    expect(transport.logger).toBe(deps.mainLogger);
    await expect(transport.listPrinters()).resolves.toBe(printers);
    expect(listPrinters).toHaveBeenCalledTimes(1);

    const [inner, refocus] = (m.withPrintRefocus.mock.calls[0] ?? []) as [
      unknown,
      PrintRefocusConfig,
    ];
    expect(inner).toBe('os-transport');
    expect(refocus.getWindow()).toBe(mainWindow);
    expect(refocus.logger).toBe(deps.mainLogger);
    expect(m.createOsPrintAdapter).toHaveBeenCalledWith({ print: 'refocused-print' });
  });

  it('counts every print as in flight (RT-772)', async () => {
    const { ports, innerPipeline, printActivity } = wire();
    let release: () => void = () => undefined;
    innerPipeline.printRendered.mockReturnValueOnce(
      new Promise((resolve) => {
        release = () => {
          resolve({ ok: true });
        };
      }),
    );
    const printing = ports.printPipeline.printRendered({ html: '<p/>' } as never);
    expect(printActivity.isActive()).toBe(true);
    release();
    await printing;
    expect(printActivity.isActive()).toBe(false);
    await ports.printPipeline.render({} as never);
    expect(innerPipeline.render).toHaveBeenCalledTimes(1);
  });
});

describe('registerReceiptPrinter — drawer', () => {
  it('reads the drawer setting of this database (RTV-154)', () => {
    const { ports, db } = wire();
    expect(m.bindDrawerSettingRepository).toHaveBeenCalledWith(db);
    expect(ports.drawerKickTransport.hasDrawer?.()).toBe(false);
    m.drawerRepo.hasDrawer.mockReturnValueOnce(true);
    expect(ports.drawerKickTransport.hasDrawer?.()).toBe(true);
  });

  it('gives the drawer settings the signed-in role, and nothing signed out', () => {
    const { getCurrent, ports } = wire();
    const drawerDeps = firstArg(m.createDrawerSettingsService) as DrawerSettingsServiceDeps;
    expect(drawerDeps.transport).toBe(ports.drawerKickTransport);
    expect(drawerDeps.repo).toBe(m.drawerRepo);
    getCurrent.mockReturnValueOnce({ role: 'manager' });
    m.resolveSessionScope.mockReturnValueOnce(SCOPE);
    expect(drawerDeps.getSession()).toEqual({ ...SCOPE, role: 'manager' });
    m.resolveSessionScope.mockReturnValueOnce(null);
    expect(drawerDeps.getSession()).toBeNull();
  });

  it('answers no_drawer_configured, never a faked open (RT-531)', async () => {
    const { ports } = wire();
    await expect(ports.drawerKickTransport.kick()).resolves.toEqual({
      ok: false,
      failure_reason: 'no_drawer_configured',
    });
  });
});

describe('registerReceiptPrinter — printer.* IPC', () => {
  it('registers the printer handlers on the guarded ipcMain with the printer service', () => {
    const { deps } = wire();
    expect(m.registerPrinterHandlers).toHaveBeenCalledTimes(1);
    expect(m.registerPrinterHandlers).toHaveBeenCalledWith(deps.guardedIpcMain, {
      service: 'printer-service',
      drawer: 'drawer-service',
      logger: deps.mainLogger,
    });
  });

  it('hands the service the shared repository, pipeline, audit and logger', async () => {
    const { ports, deps, listPrinters, printers } = wire();
    const sd = serviceDeps();
    expect(sd.repo).toBe(m.repo);
    expect(sd.printer).toBe(ports.printPipeline);
    expect(sd.audit).toBe(deps.auditEmitter);
    expect(sd.logger).toBe(deps.mainLogger);
    await expect(sd.listPrinters()).resolves.toBe(printers);
    expect(listPrinters).toHaveBeenCalledTimes(1);
  });

  it('reads no session when the scope does not resolve', () => {
    const { getCurrent, getCurrentTerminalId } = wire();
    m.resolveSessionScope.mockReturnValueOnce(null);
    expect(serviceDeps().getSession()).toBeNull();
    expect(m.resolveSessionScope).toHaveBeenCalledWith(
      getCurrent.mock.results[0]?.value,
      'terminal-1',
    );
    expect(getCurrentTerminalId).toHaveBeenCalledTimes(1);
  });

  it('passes on only the operator scope fields of a resolved session', () => {
    wire();
    m.resolveSessionScope.mockReturnValueOnce({ ...SCOPE, role: 'cashier' });
    expect(serviceDeps().getSession()).toEqual(SCOPE);
  });

  it('reads the lock state of the live session', () => {
    const { getCurrent } = wire();
    const sd = serviceDeps();
    getCurrent.mockReturnValueOnce({ lock_state: 'locked' });
    expect(sd.isSessionLocked()).toBe(true);
    getCurrent.mockReturnValueOnce({ lock_state: 'unlocked' });
    expect(sd.isSessionLocked()).toBe(false);
    getCurrent.mockReturnValueOnce(null);
    expect(sd.isSessionLocked()).toBe(false);
  });

  it('runs a change in one database transaction', () => {
    const { db, runInTransaction } = wire();
    const fn = vi.fn();
    serviceDeps().transaction(fn);
    expect(db.transaction).toHaveBeenCalledWith(fn);
    expect(runInTransaction).toHaveBeenCalledWith(fn);
  });

  it('stamps ISO times and fresh event ids', () => {
    wire();
    const sd = serviceDeps();
    expect(sd.now()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const a = sd.newEventId();
    const b = sd.newEventId();
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(a).not.toBe(b);
  });
});
