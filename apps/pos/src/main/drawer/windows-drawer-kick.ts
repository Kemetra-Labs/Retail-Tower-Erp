/**
 * RTV-154 — opens the cash drawer through the receipt printer's Windows queue.
 *
 * The drawer hangs off the printer's DK port and opens on the ESC/POS "generate pulse" command
 * (`ESC p`). The bytes go to the queue as a RAW spooler job, the Win32 way Microsoft documents
 * ("How To: Send Data Directly to a GDI Printer": OpenPrinter, StartDocPrinter with datatype RAW,
 * WritePrinter), from Windows PowerShell so no native package is added. The pulse is its own job,
 * never part of a receipt (008 AD-8), and it goes to the printer chosen on the till, else the
 * Windows default.
 *
 * `ok` means the queue finished the job: no printer reports back that the drawer really moved.
 * Nothing is sent to a printer that is offline, paused, or out of paper, and a job the queue has
 * not finished in time is deleted, so a drawer does not pop later when the printer comes back.
 * The script keeps its own deadline, under Node's, so it is alive to delete that job.
 *
 * The printer name reaches PowerShell through an environment variable only, never inside the
 * script text, and the executable is taken by its absolute path (as the update signature probe).
 */
import { execFile } from 'node:child_process';
import path from 'node:path';

import type { DrawerKickResult, DrawerKickTransport } from './drawer-kick-transport.js';

/** Under the return payout's 5 s deadline, so a slow answer is never recorded as opened. */
const DRAWER_KICK_TIMEOUT_MS = 4_500;

export const DRAWER_PRINTER_VARIABLE = 'POS_PULSE_DRAWER_PRINTER';

/** The script's exit code for a printer that could not take or finish the job. */
export const DRAWER_PRINTER_FAILED_EXIT = 3;

/**
 * Counted from the process start: the script gives up and deletes its job this long before Node
 * would kill it.
 */
const CLEANUP_MARGIN_MS = 700;
const DEADLINE_VARIABLE = 'POS_PULSE_DRAWER_DEADLINE_MS';

// C# 5 only: Windows PowerShell 5.1 compiles it with the .NET Framework compiler.
const SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class PosDrawer {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DocInfo { public string Name; public string OutputFile; public string DataType; }
  [StructLayout(LayoutKind.Sequential)]
  public struct JobHead {
    public uint JobId; public IntPtr Printer; public IntPtr Machine; public IntPtr User;
    public IntPtr Document; public IntPtr DataType; public IntPtr StatusText; public uint Status;
  }
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool OpenPrinterW(string name, out IntPtr handle, IntPtr defaults);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool ClosePrinter(IntPtr handle);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern int StartDocPrinterW(IntPtr handle, int level, [In] DocInfo info);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool EndDocPrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool StartPagePrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool EndPagePrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool WritePrinter(IntPtr handle, byte[] data, int length, out int written);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool GetDefaultPrinterW(StringBuilder name, ref int length);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool GetJobW(IntPtr handle, int jobId, int level, IntPtr job, int size, out int needed);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool SetJobW(IntPtr handle, int jobId, int level, IntPtr job, int command);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool GetPrinterW(IntPtr handle, int level, IntPtr info, int size, out int needed);

  static string DefaultPrinter() {
    int length = 0;
    GetDefaultPrinterW(null, ref length);
    if (length <= 0) return null;
    StringBuilder name = new StringBuilder(length);
    return GetDefaultPrinterW(name, ref length) ? name.ToString() : null;
  }

  // Printer: paused, error, jam, paper out or problem, offline, not available, needs a person,
  // door open. Attribute 0x400 is «use printer offline».
  const uint PrinterBlocked = 0x5010DB;
  // Job: error 0x2, offline 0x20, paper out 0x40, blocked 0x200, user intervention 0x400.
  const uint JobFailed = 0x662;
  // Job: deleting 0x4, deleted 0x100 (someone purged it before it printed).
  const uint JobPurged = 0x104;
  // Job: printed 0x80, complete 0x1000.
  const uint JobDone = 0x1080;

  // PRINTER_INFO_2: thirteen pointers, then Attributes, Priority, DefaultPriority, StartTime,
  // UntilTime, Status. A printer that cannot be asked counts as blocked.
  static bool Blocked(IntPtr handle) {
    int needed;
    GetPrinterW(handle, 2, IntPtr.Zero, 0, out needed);
    if (needed <= 0) return true;
    IntPtr buffer = Marshal.AllocHGlobal(needed);
    try {
      if (!GetPrinterW(handle, 2, buffer, needed, out needed)) return true;
      uint attributes = (uint)Marshal.ReadInt32(buffer, 13 * IntPtr.Size);
      uint status = (uint)Marshal.ReadInt32(buffer, 13 * IntPtr.Size + 20);
      return (attributes & 0x400) != 0 || (status & PrinterBlocked) != 0;
    } finally { Marshal.FreeHGlobal(buffer); }
  }

  // True once the queue finished the job: marked printed, or no longer in the queue (error 87).
  // Any other answer from the spooler is not proof; error 122 means the job grew, so ask again.
  static bool Finished(IntPtr handle, int jobId, Stopwatch clock, int deadline) {
    while (true) {
      int needed;
      GetJobW(handle, jobId, 1, IntPtr.Zero, 0, out needed);
      int error = Marshal.GetLastWin32Error();
      if (needed <= 0) return error == 87;
      IntPtr buffer = Marshal.AllocHGlobal(needed);
      try {
        bool read = GetJobW(handle, jobId, 1, buffer, needed, out needed);
        error = Marshal.GetLastWin32Error();
        if (read) {
          JobHead job = (JobHead)Marshal.PtrToStructure(buffer, typeof(JobHead));
          if ((job.Status & JobFailed) != 0) return false;
          if ((job.Status & JobDone) != 0) return true;
          if ((job.Status & JobPurged) != 0) return false;
        } else if (error != 122) {
          return error == 87;
        }
      } finally { Marshal.FreeHGlobal(buffer); }
      if (clock.ElapsedMilliseconds >= deadline) return false;
      Thread.Sleep(100);
    }
  }

  public static int Kick(string printer, int deadline) {
    Stopwatch clock = Stopwatch.StartNew();
    // Too little time left to send and then confirm: send nothing.
    if (deadline < 500) return 1;
    if (String.IsNullOrEmpty(printer)) printer = DefaultPrinter();
    if (String.IsNullOrEmpty(printer)) return 3;
    IntPtr handle;
    if (!OpenPrinterW(printer, out handle, IntPtr.Zero)) return 3;
    try {
      if (Blocked(handle)) return 3;
      DocInfo info = new DocInfo();
      info.Name = "Cash drawer";
      info.DataType = "RAW";
      // Asking the printer may have taken long: never send without time left to confirm.
      if (deadline - clock.ElapsedMilliseconds < 500) return 1;
      int jobId = StartDocPrinterW(handle, 1, info);
      if (jobId <= 0) return 3;
      // ESC p m t1 t2, for both drawer pins.
      byte[] pulse = new byte[] { 27, 112, 0, 25, 250, 27, 112, 1, 25, 250 };
      int written = 0;
      bool sent = StartPagePrinter(handle) && WritePrinter(handle, pulse, pulse.Length, out written);
      EndPagePrinter(handle);
      EndDocPrinter(handle);
      if (!sent || written != pulse.Length || !Finished(handle, jobId, clock, deadline)) {
        SetJobW(handle, jobId, 0, IntPtr.Zero, 5);
        return 3;
      }
      return 0;
    } finally { ClosePrinter(handle); }
  }
}
'@
$spent = ((Get-Date) - (Get-Process -Id $PID).StartTime).TotalMilliseconds
exit [PosDrawer]::Kick($env:${DRAWER_PRINTER_VARIABLE}, [int]($env:${DEADLINE_VARIABLE} - $spent))`;

export type DrawerExecFile = (
  file: string,
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; timeout: number; windowsHide: boolean },
  callback: (error: (Error & { code?: unknown }) | null) => void,
) => unknown;

export interface WindowsDrawerKickDeps {
  /** The till's setting, read on every kick. */
  hasDrawer: () => boolean;
  /** The chosen receipt printer's queue name; undefined for the Windows default. */
  printerName: () => string | undefined;
  execFile?: DrawerExecFile;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

const defaultExecFile: DrawerExecFile = (file, args, options, callback) =>
  execFile(file, [...args], options, (error) => {
    callback(error);
  });

const OS_ERROR: DrawerKickResult = { ok: false, failure_reason: 'os_error' };

function resultOf(error: (Error & { code?: unknown }) | null): DrawerKickResult {
  if (error === null) return { ok: true };
  return error.code === DRAWER_PRINTER_FAILED_EXIT
    ? { ok: false, failure_reason: 'printer_dk_failure' }
    : OS_ERROR;
}

/** The child's environment: no inherited module path, the printer's name and the deadline. */
function childEnv(env: NodeJS.ProcessEnv, printer: string, timeoutMs: number): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(([name]) => name.toLowerCase() !== 'psmodulepath');
  return {
    ...Object.fromEntries(kept),
    [DRAWER_PRINTER_VARIABLE]: printer,
    [DEADLINE_VARIABLE]: String(timeoutMs - CLEANUP_MARGIN_MS),
  };
}

export function createWindowsDrawerKick(deps: WindowsDrawerKickDeps): DrawerKickTransport {
  const run = deps.execFile ?? defaultExecFile;
  const env = deps.env ?? process.env;
  const powershell = path.win32.join(
    env['SystemRoot'] ?? String.raw`C:\Windows`,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );

  const timeout = deps.timeoutMs ?? DRAWER_KICK_TIMEOUT_MS;

  const send = (printer: string): Promise<DrawerKickResult> =>
    new Promise((resolve) => {
      run(
        powershell,
        ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', SCRIPT],
        {
          env: childEnv(env, printer, timeout),
          timeout,
          windowsHide: true,
        },
        (error) => {
          resolve(resultOf(error));
        },
      );
    });

  return {
    async kick() {
      try {
        if (!deps.hasDrawer()) return { ok: false, failure_reason: 'no_drawer_configured' };
        if ((deps.platform ?? process.platform) !== 'win32') return OS_ERROR;
        return await send(deps.printerName() ?? '');
      } catch {
        return OS_ERROR;
      }
    },
  };
}
