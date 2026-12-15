import type { IpcMain } from 'electron';

import {
  LOST_DEMAND_IPC_CHANNELS,
  type LostDemandRecordResponse,
} from '../../shared/lost-demand/types.js';
import type { LostDemandRecorder } from '../lost-demand/event-recorder.js';

/**
 * RT-1836 — `lostDemand:*` IPC registration. One write-only channel. The handler first requires an
 * operator session (any role: every cashier can record a customer's request), then hands the untrusted
 * payload to the recorder, which validates it in full (`parseLostDemandRequest`) before anything is
 * written. Not a sale channel: it never touches the cart, and the session-lock guard refuses it while the
 * session is locked (default deny).
 */
export interface LostDemandHandlerDeps {
  readonly record: LostDemandRecorder;
  /** True while an operator session is active. */
  readonly hasSession: () => boolean;
}

export function registerLostDemandHandlers(ipcMain: IpcMain, deps: LostDemandHandlerDeps): void {
  ipcMain.handle(
    LOST_DEMAND_IPC_CHANNELS.RECORD,
    async (_event, request: unknown): Promise<LostDemandRecordResponse> => {
      if (!deps.hasSession()) return { kind: 'refused', reason: 'no_session' };
      return deps.record(request);
    },
  );
}
