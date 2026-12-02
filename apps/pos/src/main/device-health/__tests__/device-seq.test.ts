/**
 * RT-1636: the device-sequence gate and window (`device-seq.ts`) on the real migrated schema.
 */
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  freshSalesSyncDb,
  handleFor,
  initSalesSyncSql,
  seedOutbox,
  seedSale,
} from '../../sales-sync/__tests__/__helpers__/sales-sync-fixture.js';
import {
  DeviceSeqHeldError,
  closeDeviceSeqGate,
  deviceSeqToSend,
  openDeviceSeqGate,
  readDeviceSeqWindow,
  readEventSeq,
  readGateFloor,
  readLastIssuedSeq,
} from '../device-seq.js';

const NOW = '2026-12-02T20:00:00.000Z';
let sql: SqlJsDatabase;
let db: ReturnType<typeof handleFor>;

beforeAll(async () => {
  await initSalesSyncSql();
});

beforeEach(() => {
  sql = freshSalesSyncDb();
  db = handleFor(sql);
});

afterEach(() => {
  sql.close();
});

function enqueueSale(saleId: string, terminalId = 'term-1'): void {
  seedSale(sql, { sale_id: saleId });
  seedOutbox(sql, { sale_id: saleId, terminal_id: terminalId });
}

describe('device-seq', () => {
  it('reads 0 issued and a closed gate on a fresh till', () => {
    expect(readLastIssuedSeq(db)).toBe(0);
    expect(readGateFloor(db, 'term-1')).toBeNull();
    expect(readDeviceSeqWindow(db, 'term-1')).toBeNull();
  });

  it('opens the gate at the high-water mark, idempotently, and reports the window', () => {
    enqueueSale('sale-1');
    enqueueSale('sale-2');
    openDeviceSeqGate(db, 'term-1', NOW);
    expect(readGateFloor(db, 'term-1')).toBe(2);
    enqueueSale('sale-3');
    openDeviceSeqGate(db, 'term-1', NOW); // a later acked beat keeps the floor
    expect(readDeviceSeqWindow(db, 'term-1')).toEqual({ pairingFloor: 2, lastIssued: 3 });
  });

  it('sends deviceSeq only for events enqueued after the gate opened (decided once per event)', () => {
    enqueueSale('sale-1');
    expect(deviceSeqToSend(db, 'term-1', 'sale', 'sale-1')).toBeUndefined(); // gate closed
    openDeviceSeqGate(db, 'term-1', NOW);
    // sale-1 was decided "none" on its first send: every retry keeps that, even with the gate open.
    expect(deviceSeqToSend(db, 'term-1', 'sale', 'sale-1')).toBeUndefined();
    enqueueSale('sale-2');
    expect(deviceSeqToSend(db, 'term-1', 'sale', 'sale-2')).toBe(2);
    expect(deviceSeqToSend(db, 'term-1', 'void', 'missing')).toBeUndefined(); // pre-0074 event
  });

  it('an event at the floor is sent without a seq', () => {
    enqueueSale('sale-1');
    openDeviceSeqGate(db, 'term-1', NOW);
    expect(deviceSeqToSend(db, 'term-1', 'sale', 'sale-1')).toBeUndefined();
  });

  it('a numbered retry is held while the gate is closed, and keeps its seq (never dropped)', () => {
    openDeviceSeqGate(db, 'term-1', NOW);
    enqueueSale('sale-1');
    expect(deviceSeqToSend(db, 'term-1', 'sale', 'sale-1')).toBe(1);
    // A revision-4 reply (or a 400) closed the gate: the retry waits rather than lose its seq.
    closeDeviceSeqGate(db, 'term-1');
    expect(() => deviceSeqToSend(db, 'term-1', 'sale', 'sale-1')).toThrow(DeviceSeqHeldError);
    openDeviceSeqGate(db, 'term-1', NOW);
    expect(deviceSeqToSend(db, 'term-1', 'sale', 'sale-1')).toBe(1);
    closeDeviceSeqGate(db, 'term-1');
    enqueueSale('sale-2'); // undecided while closed: sent without one
    expect(deviceSeqToSend(db, 'term-1', 'sale', 'sale-2')).toBeUndefined();
    expect(() => sql.run('UPDATE device_seq_sends SET device_seq = NULL')).toThrow(/immutable/);
    expect(() => sql.run('DELETE FROM device_seq_sends')).toThrow(/append-only/);
  });

  it('holds an undecided send until this app run confirms a gate a previous run opened', () => {
    openDeviceSeqGate(db, 'term-1', NOW, 'previous-run');
    enqueueSale('sale-1');
    expect(() => deviceSeqToSend(db, 'term-1', 'sale', 'sale-1', { bootId: 'this-run' })).toThrow(
      DeviceSeqHeldError,
    );
    // Nothing was decided: the confirming reply lets it go out numbered.
    openDeviceSeqGate(db, 'term-1', NOW, 'this-run');
    expect(readGateFloor(db, 'term-1')).toBe(0); // the floor is kept
    expect(deviceSeqToSend(db, 'term-1', 'sale', 'sale-1', { bootId: 'this-run' })).toBe(1);
  });

  it('after a restart, a numbered retry waits for this run to confirm the gate', () => {
    openDeviceSeqGate(db, 'term-1', NOW, 'previous-run');
    enqueueSale('sale-1');
    expect(deviceSeqToSend(db, 'term-1', 'sale', 'sale-1', { bootId: 'previous-run' })).toBe(1);
    // Restart: before the first heartbeat reply, the retry is held.
    expect(() => deviceSeqToSend(db, 'term-1', 'sale', 'sale-1', { bootId: 'this-run' })).toThrow(
      DeviceSeqHeldError,
    );
    openDeviceSeqGate(db, 'term-1', NOW, 'this-run');
    expect(deviceSeqToSend(db, 'term-1', 'sale', 'sale-1', { bootId: 'this-run' })).toBe(1);
  });

  it('a re-pairing starts a new window above every seq issued before it', () => {
    enqueueSale('sale-1');
    openDeviceSeqGate(db, 'term-1', NOW);
    enqueueSale('sale-2');
    openDeviceSeqGate(db, 'term-2', NOW);
    expect(readDeviceSeqWindow(db, 'term-2')).toEqual({ pairingFloor: 2, lastIssued: 2 });
    enqueueSale('sale-3', 'term-2');
    expect(readEventSeq(db, 'sale', 'sale-3')).toBe(3);
    expect(deviceSeqToSend(db, 'term-2', 'sale', 'sale-3')).toBe(3);
  });

  it('closing the gate stops the window; a re-open takes a new floor', () => {
    enqueueSale('sale-1');
    openDeviceSeqGate(db, 'term-1', NOW);
    enqueueSale('sale-2');
    closeDeviceSeqGate(db, 'term-1');
    expect(deviceSeqToSend(db, 'term-1', 'sale', 'sale-2')).toBeUndefined();
    expect(readDeviceSeqWindow(db, 'term-1')).toBeNull();
    openDeviceSeqGate(db, 'term-1', NOW);
    expect(readGateFloor(db, 'term-1')).toBe(2);
  });

  it('the readers and gate writes never throw; an undecidable send is held', () => {
    const broken = {
      prepare: () => {
        throw new Error('db closed');
      },
    };
    expect(readLastIssuedSeq(broken)).toBeNull();
    expect(readDeviceSeqWindow(broken, 'term-1')).toBeNull();
    // A send whose seq cannot be decided is held, never sent unnumbered.
    expect(() => deviceSeqToSend(broken, 'term-1', 'sale', 's')).toThrow(DeviceSeqHeldError);
    expect(() => {
      openDeviceSeqGate(broken, 'term-1', NOW);
    }).not.toThrow();
    expect(() => {
      closeDeviceSeqGate(broken, 'term-1');
    }).not.toThrow();
    expect(readGateFloor(db, null)).toBeNull();
  });
});
