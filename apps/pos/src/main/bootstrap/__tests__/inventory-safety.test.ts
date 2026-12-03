import { describe, expect, it, vi } from 'vitest';
import type { Logger } from 'pino';

vi.mock('../env.js', () => ({ resolveApiBaseUrl: () => 'https://bc.test' }));

import { registerInventorySafety } from '../inventory-safety.js';
import type { CatalogueDeps } from '../catalogue.js';
import type { PairedWorkerStarter } from '../../app/paired-workers.js';

/**
 * RT-454 S2 — `registerInventorySafety` wiring: the paired-only worker on the latch, its stop on the
 * worker registry, GET-only calls with the device token, and the logged error name on a failed sync.
 */

const STORE = '0192f5a2-3b4c-7d8e-9f01-0000000000a1';

const PAIRED = {
  kind: 'paired' as const,
  tenant_id: 't1',
  branch_id: STORE,
  terminal_id: 'term',
  terminal_label: 'l',
  paired_at: 5,
};

function wire(fetchImpl: CatalogueDeps['backendFetch'], getStatus: () => Promise<unknown>) {
  const starters: PairedWorkerStarter[] = [];
  const stops: (() => void)[] = [];
  const warn = vi.fn();
  const deps = {
    pairingStore: { getStatus },
    pairedWorkersLatch: {
      register: (_name: string, start: PairedWorkerStarter) => starters.push(start),
    },
    workerRegistry: { register: (_name: string, stop: () => void) => stops.push(stop) },
    mainLogger: { info: vi.fn(), warn } as unknown as Logger,
    backendFetch: fetchImpl,
    readSendableDeviceToken: () => Promise.resolve('device-token'),
  } as unknown as CatalogueDeps;
  const service = registerInventorySafety(deps);
  return { service, starters, stops, warn };
}

const COMMON = { safety_ttl_seconds: 300, served_at: '2026-12-03T06:00:00.000Z' };

function answer(input: RequestInfo | URL): Promise<Response> {
  const url = input instanceof Request ? input.url : input.toString();
  const body = url.includes('/snapshot')
    ? { revision: 3, holds: [], next_page_token: null, tracked_selling_enabled: true, ...COMMON }
    : {
        from_revision: 3,
        revision: 3,
        upserts: [],
        removals: [],
        has_more: false,
        tracked_selling_enabled: true,
        ...COMMON,
      };
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
}

describe('registerInventorySafety', () => {
  it('starts only through the paired latch, syncs with GETs, and registers its stop', async () => {
    const methods: (string | undefined)[] = [];
    const fetchImpl = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      methods.push(init?.method);
      return answer(input);
    });
    const { service, starters, stops } = wire(fetchImpl, () => Promise.resolve(PAIRED));
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(starters).toHaveLength(1);

    starters[0]?.({ tenant_id: 't1', branch_id: STORE, terminal_id: 'term' });
    await vi.waitFor(async () => {
      expect((await service.view()).trackedSellingEnabled).toBe(true);
    });
    expect(new Set(methods)).toEqual(new Set(['GET']));
    expect(stops).toHaveLength(1);
    stops[0]?.();
  });

  it('logs only the error name when a sync throws', async () => {
    const { service, warn } = wire(answer, () => Promise.reject(new TypeError('secret detail')));
    expect(await service.sync()).toBe('failed');
    expect(warn).toHaveBeenCalledWith({ error: 'TypeError' }, 'inventory_safety:sync_failed');
  });

  it('logs unknown for a non-Error cause', async () => {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a non-Error cause is the case under test
    const { service, warn } = wire(answer, () => Promise.reject('boom'));
    expect(await service.sync()).toBe('failed');
    expect(warn).toHaveBeenCalledWith({ error: 'unknown' }, 'inventory_safety:sync_failed');
  });
});
