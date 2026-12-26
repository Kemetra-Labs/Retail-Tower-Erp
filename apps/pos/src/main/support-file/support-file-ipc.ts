/**
 * RTV-168 — `supportFile:save`. Takes no argument. Manager or admin only, with a
 * live unlocked session (the guarded `ipcMain` already refuses a locked one).
 * One save window at a time.
 */
import type { IpcMain } from 'electron';
import type { Logger } from 'pino';

import {
  SUPPORT_FILE_IPC_CHANNELS,
  type SupportFileResult,
} from '../../shared/support-file/types.js';

export interface SupportFileIpcDeps {
  /** True for a live, unlocked manager or admin session. */
  readonly isAllowed: () => boolean;
  readonly save: () => Promise<SupportFileResult>;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
}

export function registerSupportFileHandlers(
  ipcMain: Pick<IpcMain, 'handle'>,
  deps: SupportFileIpcDeps,
): void {
  let saving = false;
  ipcMain.handle(SUPPORT_FILE_IPC_CHANNELS.SAVE, async (): Promise<SupportFileResult> => {
    if (!deps.isAllowed()) return { kind: 'refused', reason: 'not_allowed' };
    if (saving) return { kind: 'refused', reason: 'busy' };
    saving = true;
    try {
      const result = await deps.save();
      if (result.kind === 'refused') {
        deps.logger.warn({ reason: result.reason }, 'support_file:refused');
      } else {
        deps.logger.info({ outcome: result.kind }, 'support_file:done');
      }
      return result;
    } finally {
      saving = false;
    }
  });
}
