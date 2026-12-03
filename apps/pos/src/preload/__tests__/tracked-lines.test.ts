import { describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn(() => Promise.resolve({ kind: 'off' })));
vi.mock('electron', () => ({ ipcRenderer: { invoke } }));

import { trackedLines } from '../tracked-lines.js';
import { TRACKED_LINES_IPC_CHANNELS } from '../../shared/tracked-lines/channels.js';

/** RT-454 S3 — the tracked-lines preload is a thin invoke wire-up on three typed channels. */
describe('trackedLines preload bridge', () => {
  it('exposes exactly status, lots and validate', () => {
    expect(Object.keys(trackedLines).sort()).toEqual(['lots', 'status', 'validate']);
  });

  it('each member invokes its own channel with the request and nothing else', async () => {
    const lots = { product_id: '0192f5a2-3b4c-7d8e-9f01-000000000001' };
    const validate = {
      ...lots,
      code: 'LOT-42',
      quantity: '1',
      selection: 'scanned' as const,
      draft_line_ref: 'line-1',
    };
    await trackedLines.status({});
    await trackedLines.lots(lots);
    await trackedLines.validate(validate);
    expect(invoke.mock.calls).toEqual([
      [TRACKED_LINES_IPC_CHANNELS.STATUS, {}],
      [TRACKED_LINES_IPC_CHANNELS.LOTS, lots],
      [TRACKED_LINES_IPC_CHANNELS.VALIDATE, validate],
    ]);
  });
});
