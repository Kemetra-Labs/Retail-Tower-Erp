import { ipcRenderer } from 'electron';

import { TRACKED_LINES_IPC_CHANNELS } from '../shared/tracked-lines/channels.js';
import type {
  TrackedLineValidateResponse,
  TrackedLinesBridgeAPI,
  TrackedLinesStatusResponse,
  TrackedLotsResponse,
} from '../shared/tracked-lines/types.js';

/**
 * RT-454 S3 — `trackedLines.*` preload bridge. A thin contextBridge surface: each member is one
 * `ipcRenderer.invoke` on a typed channel. Main-process session gating, the tracked-selling gate and the
 * credential stay in main.
 */
export const trackedLines: TrackedLinesBridgeAPI = {
  status: (req) =>
    ipcRenderer.invoke(
      TRACKED_LINES_IPC_CHANNELS.STATUS,
      req,
    ) as Promise<TrackedLinesStatusResponse>,
  lots: (req) =>
    ipcRenderer.invoke(TRACKED_LINES_IPC_CHANNELS.LOTS, req) as Promise<TrackedLotsResponse>,
  validate: (req) =>
    ipcRenderer.invoke(
      TRACKED_LINES_IPC_CHANNELS.VALIDATE,
      req,
    ) as Promise<TrackedLineValidateResponse>,
};
