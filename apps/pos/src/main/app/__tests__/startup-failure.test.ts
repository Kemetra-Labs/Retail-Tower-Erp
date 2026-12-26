import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { DatabaseOpenError } from '../../db/client.js';
import { createSecretStore } from '../../secrets/index.js';
import {
  StartupStageError,
  classifyStartupFailure,
  refuseFatalStartup,
  runStartupStage,
  showRefusalAndExit,
  type RefusalDialog,
} from '../startup-failure.js';

/**
 * RT-1324 (RT-1125 R-39) — a till that cannot start must say why. Before this,
 * every startup failure except SchemaAheadError reached `console.error` and
 * `app.exit(1)` with no window: the cashier saw the till vanish.
 */

const USER_DATA = path.join('C:', 'Users', 'till', 'AppData', 'Roaming', 'pos-pulse');
const BACKUPS = path.join(USER_DATA, 'backups');
const ARABIC = /[\u0600-\u06FF]/;

function sqliteError(code: string): Error {
  return Object.assign(new Error(`sqlite says ${code}`), { code });
}

function harness(showMessageBox: RefusalDialog['showMessageBox'] = () => Promise.resolve({})) {
  const exit = vi.fn();
  const closeDb = vi.fn();
  const logError = vi.fn();
  const dialog = { showMessageBox: vi.fn(showMessageBox) };
  const app = { getPath: vi.fn((): string => USER_DATA), exit };
  return { exit, closeDb, logError, dialog, app };
}

/**
 * The REAL SecretStore production refusal (packaged build, no safeStorage),
 * run through the same stage wrapper as `index.ts`.
 */
function secretStoreRefusal(): unknown {
  try {
    runStartupStage('secret_store', () =>
      createSecretStore({
        handle: {
          pragma: vi.fn(),
          prepare: vi.fn(),
          exec: vi.fn(),
          transaction: vi.fn(),
          close: vi.fn(),
        },
        safeStorage: {
          isEncryptionAvailable: () => false,
          encryptString: () => Buffer.alloc(0),
          decryptString: () => '',
        },
        isPackaged: true,
        error: vi.fn(),
      }),
    );
  } catch (err) {
    return err;
  }
  throw new Error('test setup: the SecretStore did not refuse');
}

/** Let the dialog promise settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('classifyStartupFailure', () => {
  it('maps a DatabaseOpenError to database_open with its SQLite code', () => {
    expect(classifyStartupFailure(new DatabaseOpenError(sqliteError('SQLITE_CORRUPT')))).toEqual({
      failureClass: 'database_open',
      code: 'SQLITE_CORRUPT',
    });
  });

  it('maps a full disk to disk_full at any stage (SQLITE_FULL or ENOSPC)', () => {
    expect(classifyStartupFailure(new DatabaseOpenError(sqliteError('SQLITE_FULL')))).toEqual({
      failureClass: 'disk_full',
      code: 'SQLITE_FULL',
    });
    expect(classifyStartupFailure(sqliteError('ENOSPC'), 'database_migration')).toEqual({
      failureClass: 'disk_full',
      code: 'ENOSPC',
    });
  });

  it('maps the SecretStore production refusal (tagged by runStartupStage) to secret_store', () => {
    expect(classifyStartupFailure(secretStoreRefusal())).toEqual({
      failureClass: 'secret_store',
      code: undefined,
    });
  });

  it('runStartupStage returns the step result and tags a throw with the stage', () => {
    expect(runStartupStage('secret_store', () => 42)).toBe(42);
    const cause = new Error('boom');
    expect(() =>
      runStartupStage('secret_store', () => {
        throw cause;
      }),
    ).toThrow(expect.objectContaining({ failureClass: 'secret_store', cause }) as Error);
    expect(classifyStartupFailure(new StartupStageError('database_open', cause)).failureClass).toBe(
      'database_open',
    );
  });

  it('uses the stage fallback for an untyped error', () => {
    expect(classifyStartupFailure(sqliteError('SQLITE_CONSTRAINT'), 'database_migration')).toEqual({
      failureClass: 'database_migration',
      code: 'SQLITE_CONSTRAINT',
    });
    expect(classifyStartupFailure(new Error('boom'))).toEqual({
      failureClass: 'unknown',
      code: undefined,
    });
    expect(classifyStartupFailure('not even an error')).toEqual({
      failureClass: 'unknown',
      code: undefined,
    });
  });

  it('drops a code that is not a plain machine code', () => {
    const err = Object.assign(new Error('x'), { code: 'C:\\Users\\someone\\file.db' });
    expect(classifyStartupFailure(err).code).toBeUndefined();
  });
});

describe('refuseFatalStartup', () => {
  it.each([
    ['database_open', new DatabaseOpenError(sqliteError('SQLITE_NOTADB')), 'SQLITE_NOTADB'],
    ['disk_full', new DatabaseOpenError(sqliteError('SQLITE_FULL')), 'SQLITE_FULL'],
    ['secret_store', secretStoreRefusal(), undefined],
    ['unknown', new Error('logger failed'), undefined],
  ])('%s: closes the DB, shows the refusal dialog, then exits 1', async (cls, err, code) => {
    const h = harness();

    refuseFatalStartup(err, h);
    expect(h.closeDb).toHaveBeenCalledTimes(1);
    expect(h.exit).not.toHaveBeenCalled(); // not before the operator has read it
    await settle();

    expect(h.dialog.showMessageBox).toHaveBeenCalledTimes(1);
    const shown = h.dialog.showMessageBox.mock.calls.at(0)?.[0];
    expect(shown?.type).toBe('error');
    expect(shown?.title).toMatch(ARABIC);
    expect(shown?.message).toContain(cls);
    if (code) expect(shown?.message).toContain(code);
    expect(shown?.message).toContain(BACKUPS);
    expect(h.exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(h.logError).toHaveBeenCalledWith('[pos-pulse] fatal startup error:', err);
  });

  const failing = (what: string) => () => {
    throw new Error(what);
  };

  it.each<[string, (h: ReturnType<typeof harness>) => void]>([
    ['logging itself throws', (h) => h.logError.mockImplementation(failing('stderr closed'))],
    ['closing the DB throws', (h) => h.closeDb.mockImplementation(failing('close failed'))],
    ['userData cannot be resolved', (h) => h.app.getPath.mockImplementation(failing('not ready'))],
  ])('still shows the dialog and exits when %s', async (_case, breakIt) => {
    const h = harness();
    breakIt(h);

    refuseFatalStartup(new Error('boom'), h);
    await settle();

    expect(h.dialog.showMessageBox).toHaveBeenCalledTimes(1);
    expect(h.exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('names no folder when userData cannot be resolved', async () => {
    const h = harness();
    h.app.getPath.mockImplementation(failing('not ready'));

    refuseFatalStartup(new Error('boom'), h);
    await settle();

    expect(h.dialog.showMessageBox.mock.calls.at(0)?.[0].message).not.toContain('backups');
  });

  it('still exits when the dialog rejects', async () => {
    const h = harness(() => Promise.reject(new Error('no display')));

    refuseFatalStartup(new Error('boom'), h);
    await settle();

    expect(h.exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('exits at once when the dialog itself throws synchronously', () => {
    const h = harness(() => {
      throw new Error('dialog unavailable');
    });

    refuseFatalStartup(new Error('boom'), h);

    expect(h.exit).toHaveBeenCalledExactlyOnceWith(1);
  });
});

describe('showRefusalAndExit', () => {
  it('shows the given refusal as an error dialog, then exits 1', async () => {
    const h = harness();

    showRefusalAndExit({ title: 'T', body: 'B' }, h);
    expect(h.exit).not.toHaveBeenCalled();
    await settle();

    expect(h.dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith({
      type: 'error',
      title: 'T',
      message: 'B',
    });
    expect(h.exit).toHaveBeenCalledExactlyOnceWith(1);
  });
});

describe('refuseFatalStartup with a support file (RTV-168)', () => {
  const pressing = (response: number) => harness(() => Promise.resolve({ response }));
  const full = new DatabaseOpenError(sqliteError('SQLITE_FULL'));

  it('offers the button, and exits without saving on «close»', async () => {
    const h = pressing(0);
    const saveSupportFile = vi.fn(() => Promise.resolve({ kind: 'saved' }));

    refuseFatalStartup(full, { ...h, saveSupportFile });
    await settle();

    expect(h.dialog.showMessageBox.mock.calls.at(0)?.[0].buttons).toHaveLength(2);
    expect(saveSupportFile).not.toHaveBeenCalled();
    expect(h.exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it.each([
    [{ kind: 'saved' }, 2],
    [{ kind: 'refused', reason: 'disk_full' }, 2],
    [{ kind: 'cancelled' }, 1],
  ])('saves, says how it went (%o), then exits', async (result, dialogs) => {
    const h = pressing(1);
    const saveSupportFile = vi.fn(() => Promise.resolve(result));

    refuseFatalStartup(full, { ...h, saveSupportFile });
    await settle();

    expect(saveSupportFile).toHaveBeenCalledExactlyOnceWith('disk_full (SQLITE_FULL)');
    expect(h.dialog.showMessageBox).toHaveBeenCalledTimes(dialogs);
    expect(h.exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('offers it on a migration refusal too', async () => {
    const h = pressing(1);
    const saveSupportFile = vi.fn(() => Promise.resolve({ kind: 'saved' }));
    showRefusalAndExit(
      { title: 't', body: 'b' },
      { app: h.app, dialog: h.dialog, saveSupportFile },
    );
    await settle();
    expect(saveSupportFile).toHaveBeenCalledExactlyOnceWith('startup_refused');
    expect(h.exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('still exits when saving throws', async () => {
    const h = pressing(1);
    refuseFatalStartup(full, {
      ...h,
      saveSupportFile: () => Promise.reject(new Error('no window')),
    });
    await settle();
    expect(h.exit).toHaveBeenCalledExactlyOnceWith(1);
  });
});
