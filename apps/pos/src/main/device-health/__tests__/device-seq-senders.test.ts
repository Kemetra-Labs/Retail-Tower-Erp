/**
 * RT-1636: the sale capture and the return carry `deviceSeq` exactly when the device-sequence gate
 * says so (the void wire body is covered in `sale-void-client.test.ts`).
 */
import { beforeAll, describe, expect, it } from 'vitest';

import {
  freshSalesSyncDb,
  handleFor,
  initSalesSyncSql,
  seedOutbox,
  seedSale,
} from '../../sales-sync/__tests__/__helpers__/sales-sync-fixture.js';
import { createFakeSaleSyncClient } from '../../sales-sync/sale-sync-client-types.js';
import { createSaleSyncEngine } from '../../sales-sync/sale-sync-engine.js';
import { createSaleSyncStateRepo } from '../../sales-sync/sale-sync-state-repo.js';
import { bindSalesRepository } from '../../sales/repositories/sales.repository.js';
import { withDeviceSeqJson } from '../../returns/returns-dispatch.js';
import { deviceSeqToSend, openDeviceSeqGate } from '../device-seq.js';

beforeAll(async () => {
  await initSalesSyncSql();
});

async function drainOnce(opts: { openGateAfterFirstSale: boolean; throwing?: boolean }) {
  const db = freshSalesSyncDb();
  const handle = handleFor(db);
  const client = createFakeSaleSyncClient([{ kind: 'ok', saleRef: null }]);
  seedSale(db, { sale_id: 'sale-1' });
  seedOutbox(db, { sale_id: 'sale-1', enqueued_at: '2026-06-07T10:00:01.000Z' });
  if (opts.openGateAfterFirstSale) openDeviceSeqGate(handle, 'term-1', '2026-06-07T10:00:02.000Z');
  seedSale(db, { sale_id: 'sale-2' });
  seedOutbox(db, { sale_id: 'sale-2', enqueued_at: '2026-06-07T10:00:03.000Z' });
  const engine = createSaleSyncEngine({
    client,
    stateRepo: createSaleSyncStateRepo(handle),
    salesRepo: bindSalesRepository(handle),
    tenantId: 'tenant-1',
    branchId: 'branch-1',
    resolveTerminalId: () => 'term-1',
    getOperatorToken: () => 'tok-1',
    now: () => '2026-06-07T10:05:00.000Z',
    backoff: { baseMs: 1000, maxMs: 300_000 },
    deviceSeqFor: (saleId) => {
      if (opts.throwing === true) throw new Error('db closed');
      return deviceSeqToSend(handle, 'term-1', 'sale', saleId);
    },
  });
  const admission = engine.runTickOnce();
  if (admission.kind === 'started') await admission.completed;
  db.close();
  return client.calls;
}

describe('RT-1636: deviceSeq on the sale capture', () => {
  it('a sale enqueued after the gate opened carries its seq; one enqueued before does not', async () => {
    const calls = await drainOnce({ openGateAfterFirstSale: true });
    expect(calls.map((c) => [c.externalId.length > 0, c.deviceSeq])).toEqual([
      [true, undefined],
      [true, 2],
    ]);
    expect(Object.keys(calls[0] ?? {})).not.toContain('deviceSeq');
  });

  it('a closed gate sends the body an older Backend-Core accepts', async () => {
    const calls = await drainOnce({ openGateAfterFirstSale: false });
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => !('deviceSeq' in c))).toBe(true);
  });

  it('a throwing reader holds the sale: it is never sent without its seq', async () => {
    const calls = await drainOnce({ openGateAfterFirstSale: true, throwing: true });
    expect(calls).toHaveLength(0);
  });
});

describe('RT-1636: deviceSeq on the frozen return body', () => {
  const body = JSON.stringify({ sourceSystem: 'pos-pulse', externalId: 'r-1', lines: [] });

  it('appends deviceSeq as the last key, deterministically', () => {
    const sent = withDeviceSeqJson(body, 9);
    expect(Object.keys(JSON.parse(sent) as object).at(-1)).toBe('deviceSeq');
    expect(JSON.parse(sent)).toEqual({ ...(JSON.parse(body) as object), deviceSeq: 9 });
    expect(withDeviceSeqJson(body, 9)).toBe(sent);
  });

  it('leaves the frozen bytes unchanged when no seq is due or the body is not an object', () => {
    expect(withDeviceSeqJson(body, undefined)).toBe(body);
    expect(withDeviceSeqJson('not json', 9)).toBe('not json');
    expect(withDeviceSeqJson('[1]', 9)).toBe('[1]');
  });
});
