import { ipcRenderer } from 'electron';

import {
  LOST_DEMAND_IPC_CHANNELS,
  type LostDemandBridgeAPI,
  type LostDemandRecordResponse,
} from '../shared/lost-demand/types.js';

/**
 * RT-1836 — `lostDemand.*` preload bridge. One member, one `ipcRenderer.invoke` on one typed channel.
 * Main validates the payload in full and gates it on the operator session; nothing here is trusted.
 */
export const lostDemand: LostDemandBridgeAPI = {
  record: (request) =>
    ipcRenderer.invoke(
      LOST_DEMAND_IPC_CHANNELS.RECORD,
      request,
    ) as Promise<LostDemandRecordResponse>,
};
