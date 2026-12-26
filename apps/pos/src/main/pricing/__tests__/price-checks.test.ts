import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PriceChecks } from '../price-checks.js';

const stream = (checkNow: () => Promise<void>, requestTick = checkNow) => ({
  checkNow,
  requestTick,
  checkFresh: checkNow,
});

describe('PriceChecks', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does nothing while no stream runs', async () => {
    const checks = new PriceChecks(() => 0);
    checks.soon();
    checks.afresh();
    await checks.now();
  });

  it('waits for the check, and no longer than 5 seconds', async () => {
    const checks = new PriceChecks(() => 0);
    let finish = (): void => undefined;
    checks.bind(
      stream(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      ),
    );
    const ended = vi.fn();
    const first = checks.now().then(ended);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(ended).not.toHaveBeenCalled();
    finish();
    await first;

    const second = checks.now().then(ended);
    await vi.advanceTimersByTimeAsync(5_000);
    await second;
    expect(ended).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits up to 15 seconds for an answer from after now', async () => {
    const checks = new PriceChecks(() => 0);
    await checks.fresh();
    checks.bind(stream(() => new Promise(() => undefined)));
    const ended = vi.fn();
    const asked = checks.fresh().then(ended);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await asked;
    expect(ended).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('answers a failed check like an ended one', async () => {
    const checks = new PriceChecks(() => 0);
    checks.bind(stream(() => Promise.reject(new Error('offline'))));
    await checks.now();
    checks.soon();
    checks.afresh();
  });

  it('asks in the background once in 30 seconds, until the stream stops', () => {
    let nowMs = 0;
    const check = vi.fn(() => Promise.resolve());
    const checks = new PriceChecks(() => nowMs);
    checks.bind(stream(check));
    checks.soon();
    nowMs = 29_999;
    checks.soon();
    expect(check).toHaveBeenCalledTimes(1);
    nowMs = 30_000;
    checks.soon();
    expect(check).toHaveBeenCalledTimes(2);
    checks.bind(null);
    nowMs = 90_000;
    checks.soon();
    expect(check).toHaveBeenCalledTimes(2);
  });
});
