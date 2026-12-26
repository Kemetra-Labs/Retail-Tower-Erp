/** RTV-168 — `supportFile.save()` invokes its channel with no argument. */
import { describe, expect, it, vi } from 'vitest';

import { SUPPORT_FILE_IPC_CHANNELS } from '../../shared/support-file/types.js';

const ipcRendererInvoke = vi.fn(() => Promise.resolve({ kind: 'saved' }));

vi.mock('electron', () => ({
  ipcRenderer: { invoke: ipcRendererInvoke, on: vi.fn(), removeListener: vi.fn(), send: vi.fn() },
  contextBridge: { exposeInMainWorld: vi.fn() },
}));

describe('preload support file bridge', () => {
  it('save invokes its channel and carries nothing', async () => {
    const { supportFile } = await import('../support-file');
    await expect(supportFile.save()).resolves.toEqual({ kind: 'saved' });
    expect(ipcRendererInvoke).toHaveBeenCalledExactlyOnceWith(SUPPORT_FILE_IPC_CHANNELS.SAVE);
  });
});
