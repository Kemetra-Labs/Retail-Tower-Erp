import { ipcRenderer } from 'electron';

import {
  SUPPORT_FILE_IPC_CHANNELS,
  type SupportFileBridgeAPI,
  type SupportFileResult,
} from '../shared/support-file/types.js';

/** RTV-168 — `supportFile.save()`. Main checks the manager session and does all the work. */
export const supportFile: SupportFileBridgeAPI = {
  save: () => ipcRenderer.invoke(SUPPORT_FILE_IPC_CHANNELS.SAVE) as Promise<SupportFileResult>,
};
