/**
 * RTV-154 — the drawer pulse through the Windows spooler. The process is faked here; the last
 * case runs the real script and needs Windows, where it proves the embedded C# compiles under
 * Windows PowerShell and a missing printer is a loud failure. CI runs Vitest on Linux, so that
 * case runs only when someone runs this file on a Windows machine.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  createWindowsDrawerKick,
  DRAWER_PRINTER_FAILED_EXIT,
  DRAWER_PRINTER_VARIABLE,
  type DrawerExecFile,
  type WindowsDrawerKickDeps,
} from '../windows-drawer-kick.js';

type Exit = Parameters<DrawerExecFile>[3];

function fakeExec(error: (Error & { code?: unknown }) | null = null) {
  return vi.fn<DrawerExecFile>((_file, _args, _options, callback: Exit) => {
    callback(error);
    return undefined;
  });
}

function kicker(over: Partial<WindowsDrawerKickDeps> = {}) {
  const execFile = fakeExec();
  const transport = createWindowsDrawerKick({
    hasDrawer: () => true,
    printerName: () => 'XP-80C',
    execFile,
    platform: 'win32',
    env: { SystemRoot: 'D:\\Windows', PSModulePath: 'x', PATH: 'p' },
    ...over,
  });
  return { transport, execFile };
}

describe('createWindowsDrawerKick', () => {
  it('runs PowerShell by its absolute path, with the printer name in the environment only', async () => {
    const { transport, execFile } = kicker({ printerName: () => `Front' till; rm` });
    await expect(transport.kick()).resolves.toEqual({ ok: true });
    const [file, args, options] = execFile.mock.calls[0] ?? [];
    expect(file).toBe('D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(args?.join(' ')).not.toContain(`Front' till`);
    expect(args?.join(' ')).toContain('27, 112, 0, 25, 250');
    expect(options?.env[DRAWER_PRINTER_VARIABLE]).toBe(`Front' till; rm`);
    expect(options?.env['PSModulePath']).toBeUndefined();
    expect(options?.timeout).toBeLessThan(5_000);
    // The script's own deadline leaves it time to delete its job before it is killed.
    expect(Number(options?.env['POS_PULSE_DRAWER_DEADLINE_MS'])).toBeLessThan(
      options?.timeout ?? 0,
    );
  });

  it('asks for the Windows default printer with an empty name', async () => {
    const { transport, execFile } = kicker({ printerName: () => undefined });
    await transport.kick();
    expect(execFile.mock.calls[0]?.[2].env[DRAWER_PRINTER_VARIABLE]).toBe('');
  });

  it('sends nothing on a till with no drawer', async () => {
    const { transport, execFile } = kicker({ hasDrawer: () => false });
    await expect(transport.kick()).resolves.toEqual({
      ok: false,
      failure_reason: 'no_drawer_configured',
    });
    expect(execFile).not.toHaveBeenCalled();
  });

  it.each([
    [DRAWER_PRINTER_FAILED_EXIT, 'printer_dk_failure'],
    [1, 'os_error'],
    ['ENOENT', 'os_error'],
  ])('answers exit %s as %s', async (code, reason) => {
    const { transport } = kicker({ execFile: fakeExec(Object.assign(new Error('x'), { code })) });
    await expect(transport.kick()).resolves.toEqual({ ok: false, failure_reason: reason });
  });

  it('never rejects, and never claims an opening off Windows', async () => {
    await expect(kicker({ platform: 'linux' }).transport.kick()).resolves.toEqual({
      ok: false,
      failure_reason: 'os_error',
    });
    const throwing = kicker({
      execFile: () => {
        throw new Error('spawn');
      },
    });
    await expect(throwing.transport.kick()).resolves.toEqual({
      ok: false,
      failure_reason: 'os_error',
    });
  });

  it.runIf(process.platform === 'win32')(
    'the real script compiles and fails on a printer that does not exist',
    async () => {
      const transport = createWindowsDrawerKick({
        hasDrawer: () => true,
        printerName: () => 'RetailTower no such printer',
        timeoutMs: 60_000,
      });
      await expect(transport.kick()).resolves.toEqual({
        ok: false,
        failure_reason: 'printer_dk_failure',
      });
    },
    90_000,
  );
});
