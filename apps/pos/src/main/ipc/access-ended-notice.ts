import type { IpcMain } from 'electron';

import type { AccessEndedNoticeView } from '../../shared/bridge-api.js';
import { ACCESS_ENDED_NOTICE_IPC_CHANNELS } from '../../shared/operator/channels.js';
import type { AccessEndedNotice } from '../operator/access-ended-notice.js';

/**
 * RT-1622 (owner decision 2) — `operator:get-access-ended-notice` and
 * `operator:dismiss-access-ended-notice`. Both take no renderer argument (any
 * sent is ignored), like `operator:dismiss-shift-closed-notice`. The read
 * answers `{ kind: 'access_ended' }` or null and never names an operator.
 */
export function registerAccessEndedNoticeHandlers(
  ipcMain: IpcMain,
  deps: { notice: AccessEndedNotice },
): void {
  ipcMain.handle(ACCESS_ENDED_NOTICE_IPC_CHANNELS.GET, (): AccessEndedNoticeView | null =>
    deps.notice.view(),
  );
  ipcMain.handle(ACCESS_ENDED_NOTICE_IPC_CHANNELS.DISMISS, (): void => {
    deps.notice.dismiss();
  });
}
