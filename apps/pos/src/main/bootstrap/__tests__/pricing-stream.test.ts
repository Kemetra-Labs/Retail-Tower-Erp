/**
 * RTV-20 B4 — `registerPricingStream`. This build must not send one pricing request: each would claim
 * that the till can follow a cutover, which it cannot do yet (spec 044 §7.3).
 */
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createWorkerRegistry } from '../../app/bootstrap-workers.js';
import { createPairedWorkers } from '../../app/paired-workers.js';
import { handleFor } from '../../catalogue/__tests__/__helpers__/catalogue-fixture.js';
import {
  cloneMigratedDb,
  initMigratedDbTemplate,
} from '../../db/__tests__/__helpers__/migrated-db.js';

vi.mock('../env.js', () => ({ resolveApiBaseUrl: () => 'https://bc.test' }));

import { registerPricingStream } from '../pricing-stream.js';

const TERMINAL = { tenant_id: 't', branch_id: 'b', terminal_id: 'term' };
let db: SqlJsDatabase;

beforeAll(initMigratedDbTemplate);
beforeEach(() => {
  db = cloneMigratedDb();
  db.run(
    `INSERT INTO terminal_assignment (id, tenant_id, branch_id, terminal_id, terminal_label, paired_at)
     VALUES (1, 't', 'b', 'term', 'Till 1', 100)`,
  );
});
afterEach(() => {
  db.close();
});

function boot(ready?: boolean, answer = new Response(null, { status: 503 })) {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const backendFetch = vi.fn(() => Promise.resolve(answer.clone()));
  const refreshCatalogue = vi.fn();
  const pairedWorkersLatch = createPairedWorkers({ logger });
  const workerRegistry = createWorkerRegistry({ logger });
  const deps = {
    db: handleFor(db),
    pairedWorkersLatch,
    workerRegistry,
    mainLogger: logger,
    backendFetch,
    readSendableDeviceToken: () => Promise.resolve('device-token'),
  } as unknown as Parameters<typeof registerPricingStream>[0];
  registerPricingStream(deps, refreshCatalogue, ready);
  pairedWorkersLatch.notifyPaired(TERMINAL);
  return { backendFetch, workerRegistry, refreshCatalogue };
}

const settled = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 20));

describe('registerPricingStream', () => {
  it('is switched off in this build: a paired till sends no pricing request', async () => {
    const { backendFetch, workerRegistry } = boot();
    await settled();
    expect(backendFetch).not.toHaveBeenCalled();
    expect(workerRegistry.hasRegistered()).toBe(false);
  });

  it('once switched on, reads the manifest at pairing and stops with the workers', async () => {
    const { backendFetch, workerRegistry } = boot(true);
    await settled();
    expect(backendFetch).toHaveBeenCalledTimes(1);
    expect(backendFetch).toHaveBeenCalledWith(
      'https://bc.test/api/pos/v1/pricing/manifest',
      expect.anything(),
    );
    workerRegistry.stopAll();
    expect(workerRegistry.hasRegistered()).toBe(false);
  });

  it('once switched on, sends the queued reports every 30 seconds until the stop', async () => {
    vi.useFakeTimers();
    try {
      db.run(
        `INSERT INTO pricing_ack_queue (tenant_id, branch_id, terminal_id, paired_at, status,
           store_revision, time_basis_epoch, clock_state)
         VALUES ('t', 'b', 'term', 100, 'received', 1, 0, 'anchored')`,
      );
      const { backendFetch, workerRegistry } = boot(true);
      const acks = (): number =>
        (backendFetch.mock.calls as unknown[][]).filter(([url]) => String(url).endsWith('/acks'))
          .length;
      await vi.advanceTimersByTimeAsync(29_000);
      expect(acks()).toBe(0);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(acks()).toBe(1);
      workerRegistry.stopAll();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(acks()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a report that is being sent at the stop in its queue', async () => {
    vi.useFakeTimers();
    try {
      db.run(
        `INSERT INTO pricing_ack_queue (tenant_id, branch_id, terminal_id, paired_at, status,
           store_revision, time_basis_epoch, clock_state)
         VALUES ('t', 'b', 'term', 100, 'received', 1, 0, 'anchored')`,
      );
      const { backendFetch, workerRegistry } = boot(true);
      await vi.advanceTimersByTimeAsync(29_000);
      backendFetch.mockImplementation(() => {
        workerRegistry.stopAll();
        return Promise.resolve(new Response(null, { status: 202 }));
      });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(db.exec('SELECT COUNT(*) FROM pricing_ack_queue')[0]?.values).toEqual([[1]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks for a catalogue once the manifest differs from the one the till holds', async () => {
    db.run(
      `INSERT INTO catalogue_sync_state (tenant_id, branch_id, pricing_authority)
       VALUES ('t', 'b', 'pricing')`,
    );
    const manifest = (authority: string): Response =>
      Response.json({
        authority,
        storeRevision: null,
        timeBasisEpoch: 0,
        serverTime: '2026-12-23T10:00:00.000Z',
        contentHash: null,
        entryCount: 0,
        urgent: false,
      });
    const { backendFetch, workerRegistry, refreshCatalogue } = boot(true, manifest('legacy'));
    await settled();
    expect(backendFetch).toHaveBeenCalled();
    expect(refreshCatalogue).toHaveBeenCalledTimes(1);
    workerRegistry.stopAll();

    const same = boot(true, manifest('pricing'));
    await settled();
    expect(same.refreshCatalogue).not.toHaveBeenCalled();
    same.workerRegistry.stopAll();
  });
});
