import { describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn(() => Promise.resolve({ kind: 'recorded' })));
vi.mock('electron', () => ({ ipcRenderer: { invoke } }));

import { lostDemand } from '../lost-demand.js';
import { LOST_DEMAND_IPC_CHANNELS } from '../../shared/lost-demand/types.js';

/** RT-1836 — the lost-demand preload is one thin invoke on one typed channel. */
describe('lostDemand preload bridge', () => {
  it('exposes exactly record', () => {
    expect(Object.keys(lostDemand)).toEqual(['record']);
  });

  it('invokes lostDemand:record with the request and nothing else', async () => {
    const req = { item_kind: 'barcode', barcode: '1', reason: 'not_carried', quantity: 1 } as const;
    await expect(lostDemand.record(req)).resolves.toEqual({ kind: 'recorded' });
    expect(invoke.mock.calls).toEqual([[LOST_DEMAND_IPC_CHANNELS.RECORD, req]]);
    expect(LOST_DEMAND_IPC_CHANNELS.RECORD).toBe('lostDemand:record');
  });
});
