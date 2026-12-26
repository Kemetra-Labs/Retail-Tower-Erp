import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  registerSupportFile,
  saveStartupSupportFile,
  type RegisterSupportFileDeps,
} from '../support-file.js';

const focused = vi.hoisted(() => ({ window: null as object | null }));
vi.mock('electron', () => ({ BrowserWindow: { getFocusedWindow: () => focused.window } }));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'support-file-boot-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  focused.window = null;
});

const electron = () => ({
  app: { getPath: () => dir },
  dialog: {
    showSaveDialog: vi.fn(() =>
      Promise.resolve({ canceled: false, filePath: path.join(dir, 'out.txt') }),
    ),
  },
});

const written = (): string => readFileSync(path.join(dir, 'out.txt'), 'utf8');

const paired = {
  kind: 'paired',
  tenant_id: 'tenant-1',
  branch_id: 'branch-1',
  terminal_id: 'terminal-1',
  terminal_label: 'Ahmed till',
};

function register(
  role: 'cashier' | 'manager' | 'admin',
  lock_state = 'active',
  getStatus: () => Promise<object> = () => Promise.resolve(paired),
  chosenPrinter?: string,
) {
  let handler: (() => Promise<unknown>) | undefined;
  const sql: string[] = [];
  const fakes = electron();
  registerSupportFile({
    ...fakes,
    guardedIpcMain: {
      handle: (_channel: string, fn: () => unknown) => {
        handler = () => Promise.resolve(fn());
      },
    },
    db: {
      prepare: (text: string) => {
        sql.push(text);
        return { all: () => [{ name: '0085_x.sql' }], get: () => undefined };
      },
    },
    mainLogger: { info: vi.fn(), warn: vi.fn() },
    operatorSessionManager: { getCurrent: () => ({ role, lock_state }) },
    pairingStore: {
      getStatus,
      getCurrentTerminalId: () => 'terminal-1',
    },
    chosenPrinterName: () => chosenPrinter,
    connectionMonitor: { snapshot: () => ({ lastContactAt: '2026-12-26T07:00:00.000Z' }) },
  } as unknown as RegisterSupportFileDeps);
  return { call: () => handler?.(), sql, dialog: fakes.dialog };
}

describe('registerSupportFile', () => {
  it('saves the till facts for a manager, reading the database only', async () => {
    const { call, sql } = register('manager');
    await expect(call()).resolves.toEqual({ kind: 'saved' });
    const file = written();
    expect(file).toContain('"terminal_id": "terminal-1"');
    expect(file).toContain('"database_version": "0085_x.sql"');
    expect(file).toContain('"printer": "windows_default"');
    expect(file).toContain('"last_server_contact_at": "2026-12-26T07:00:00.000Z"');
    expect(file).not.toContain('Ahmed');
    expect(sql.every((text) => text.trimStart().startsWith('SELECT'))).toBe(true);
  });

  it.each([
    ['cashier', 'active'],
    ['manager', 'locked'],
  ] as const)('refuses a %s session that is %s', async (role, lockState) => {
    const { call, dialog } = register(role, lockState);
    await expect(call()).resolves.toEqual({ kind: 'refused', reason: 'not_allowed' });
    expect(dialog.showSaveDialog).not.toHaveBeenCalled();
  });

  it('saves from the start-failure screen with no database and no session', async () => {
    await expect(saveStartupSupportFile(electron(), 'database_open')).resolves.toEqual({
      kind: 'saved',
    });
    expect(written()).toContain('"startup_failure": "database_open"');
    expect(written()).toContain('"tenant_id": null');
  });

  it.each([
    ['unpaired', () => Promise.resolve({ kind: 'unpaired' })],
    ['unreadable', () => Promise.reject(new Error('token store'))],
  ])('still saves when the pairing is %s', async (_name, getStatus) => {
    const { call } = register('admin', 'active', getStatus, 'XP-80C');
    await expect(call()).resolves.toEqual({ kind: 'saved' });
    expect(written()).toContain('"tenant_id": null');
    expect(written()).toContain('"sales_waiting": null');
    expect(written()).toContain('"printer": "XP-80C"');
  });

  it('opens the save window on the till window, and writes nothing when it is closed', async () => {
    focused.window = {};
    const fakes = electron();
    fakes.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' });
    await expect(saveStartupSupportFile(fakes, 'unknown')).resolves.toEqual({
      kind: 'cancelled',
    });
    expect(fakes.dialog.showSaveDialog.mock.calls.at(0)).toHaveLength(2);
  });
});
