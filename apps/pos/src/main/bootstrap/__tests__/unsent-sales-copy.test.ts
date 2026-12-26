import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DatabaseHandle } from '../../db/client.js';

const run = vi.fn(() => Promise.resolve('nothing_unsent'));
const stop = vi.fn();
let clock: (() => Date) | undefined;
vi.mock('../../db/unsent-sales-copy.js', () => ({
  bindOnlineBackup: () => vi.fn(),
  createUnsentSalesCopier: (deps: { now: () => Date }) => {
    clock = deps.now;
    return { run, stop };
  },
}));

const { registerUnsentSalesCopy, UNSENT_COPY_INTERVAL_MS } =
  await import('../unsent-sales-copy.js');

afterEach(() => {
  vi.useRealTimers();
});

describe('registerUnsentSalesCopy', () => {
  it('copies at start and every minute, and stops before the database closes', () => {
    vi.useFakeTimers();
    let stopWorker = (): void => undefined;
    registerUnsentSalesCopy({
      db: {} as DatabaseHandle,
      app: { getPath: () => '/u' },
      workerRegistry: {
        register: (_name, stopFn) => {
          stopWorker = stopFn;
        },
      },
      mainLogger: {} as never,
    });
    expect(clock?.()).toEqual(new Date());
    vi.advanceTimersByTime(0);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(UNSENT_COPY_INTERVAL_MS);
    expect(run).toHaveBeenCalledTimes(2);
    stopWorker();
    vi.advanceTimersByTime(UNSENT_COPY_INTERVAL_MS);
    expect(run).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
