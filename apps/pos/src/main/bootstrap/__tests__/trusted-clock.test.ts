/**
 * RTV-20 B4 — `registerTrustedClock`: the sealed store is bound, the OS resume and the once-a-minute
 * read reach the clock, and its stop runs last with one more read. A failure never stops the boot.
 */
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createWorkerRegistry } from '../../app/bootstrap-workers.js';
import { handleFor } from '../../catalogue/__tests__/__helpers__/catalogue-fixture.js';
import {
  cloneMigratedDb,
  initMigratedDbTemplate,
} from '../../db/__tests__/__helpers__/migrated-db.js';
import { aeadSafeStorage } from '../../operator/__tests__/__helpers__/offline-grant-fixture.js';
import type { TrustedClockWiringDeps } from '../trusted-clock.js';

let db: SqlJsDatabase;

beforeAll(initMigratedDbTemplate);
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  db = cloneMigratedDb();
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
});

/** A fresh process: the clock is a module singleton. */
async function boot(over: Partial<TrustedClockWiringDeps> = {}) {
  const { trustedClock } = await import('../../trusted-clock/runtime.js');
  const { registerTrustedClock } = await import('../trusted-clock.js');
  const listeners = new Set<() => void>();
  const workers = createWorkerRegistry({ logger: { error: vi.fn() } });
  const warn = vi.fn();
  const start = (): void => {
    registerTrustedClock({
      db: handleFor(db),
      safeStorage: aeadSafeStorage(),
      powerMonitor: {
        on: (_event, listener) => listeners.add(listener),
        removeListener: (_event, listener) => listeners.delete(listener),
      },
      workerRegistry: workers,
      mainLogger: { warn },
      ...over,
    });
  };
  const online = (): string => trustedClock.observe(Date.now(), performance.now()).outcome;
  return { trustedClock, start, listeners, workers, warn, online };
}

const savedMarks = (): unknown =>
  db.exec('SELECT sealed_body FROM trusted_clock_marks')[0]?.values[0]?.[0];

describe('registerTrustedClock', () => {
  it('gives no trusted time and saves nothing before it runs', async () => {
    const { trustedClock, start, online } = await boot();
    expect(online()).toBe('no_marks');
    expect(trustedClock.read().lowerMs).toBeNull();
    expect(savedMarks()).toBeUndefined();
    start();
    expect(savedMarks()).toBeDefined();
    expect(online()).toBe('anchored');
  });

  it('seals the trusted time once a minute', async () => {
    const { start, online } = await boot();
    start();
    online();
    const before = savedMarks();
    vi.advanceTimersByTime(59_000);
    expect(savedMarks()).toEqual(before);
    vi.advanceTimersByTime(1_000);
    expect(savedMarks()).not.toEqual(before);
  });

  it('drops the anchor when the OS resumes', async () => {
    const { trustedClock, start, listeners, online } = await boot();
    start();
    online();
    expect(trustedClock.read().state).toBe('anchored');
    for (const resume of listeners) resume();
    expect(trustedClock.read().state).toBe('unverified');
  });

  it('stops the reads and the listener, with one last read', async () => {
    const { start, listeners, workers, online } = await boot();
    start();
    online();
    const before = savedMarks();
    workers.stopAll();
    const last = savedMarks();
    expect(last).not.toEqual(before);
    expect(listeners.size).toBe(0);
    vi.advanceTimersByTime(300_000);
    expect(savedMarks()).toEqual(last);
  });

  it('never stops the boot when it cannot start, and trusts no time then', async () => {
    const { start, warn, online } = await boot({
      powerMonitor: {
        on: () => {
          throw new TypeError('no power monitor');
        },
        removeListener: vi.fn(),
      },
    });
    expect(start).not.toThrow();
    expect(warn).toHaveBeenCalledWith({ error: 'TypeError' }, 'trusted_clock:start_failed');
    expect(online()).toBe('no_marks');
  });
});
