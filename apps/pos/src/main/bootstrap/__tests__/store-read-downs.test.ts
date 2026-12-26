import { afterEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  registerBranding: vi.fn(),
  refresh: vi.fn(() => Promise.resolve('updated')),
  stop: vi.fn(),
  now: undefined as (() => string) | undefined,
}));

vi.mock('../branding.js', () => ({ registerBranding: m.registerBranding }));
vi.mock('../env.js', () => ({ resolveApiBaseUrl: () => 'https://bc.test' }));
vi.mock('../../receipt-details/details-service.js', () => ({
  createDetailsService: (deps: { now: () => string }) => {
    m.now = deps.now;
    return { refresh: m.refresh, stop: m.stop };
  },
}));

import type { PairedWorkerStarter } from '../../app/paired-workers.js';
import { RECEIPT_DETAILS_TICK_INTERVAL_MS } from '../receipt-details.js';
import { registerStoreReadDowns, type StoreReadDownDeps } from '../store-read-downs.js';

/** RTV-166 — the read-down triggers: paired start, hourly, each new operator session. */
describe('registerStoreReadDowns', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('reads at paired start, hourly and at a new session, and stops with the workers', async () => {
    vi.useFakeTimers();
    const starters: PairedWorkerStarter[] = [];
    const stops: (() => void)[] = [];
    const sessions: (() => void)[] = [];
    const logger = { info: vi.fn(), warn: vi.fn() };
    registerStoreReadDowns({
      db: { prepare: vi.fn() },
      pairingStore: {},
      pairedWorkersLatch: {
        register: (_name: string, start: PairedWorkerStarter) => starters.push(start),
      },
      workerRegistry: { register: (_name: string, stop: () => void) => stops.push(stop) },
      operatorSessionManager: { onStarted: (listener: () => void) => sessions.push(listener) },
      mainLogger: logger,
    } as unknown as StoreReadDownDeps);
    expect(m.registerBranding).toHaveBeenCalledOnce();
    expect(m.refresh).not.toHaveBeenCalled();
    expect(m.now?.()).toBe(new Date().toISOString());

    starters[0]?.({} as Parameters<PairedWorkerStarter>[0]);
    sessions[0]?.();
    await vi.advanceTimersByTimeAsync(RECEIPT_DETAILS_TICK_INTERVAL_MS);
    expect(m.refresh).toHaveBeenCalledTimes(3);

    m.refresh.mockResolvedValueOnce('failed');
    stops[0]?.();
    await vi.advanceTimersByTimeAsync(RECEIPT_DETAILS_TICK_INTERVAL_MS);
    expect(m.refresh).toHaveBeenCalledTimes(3);
    expect(m.stop).toHaveBeenCalledOnce();

    sessions[0]?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(logger.warn).toHaveBeenCalledWith({ result: 'failed' }, 'receipt_details:refresh');
  });
});
