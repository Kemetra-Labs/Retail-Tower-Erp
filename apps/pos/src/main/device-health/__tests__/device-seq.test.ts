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

  it('sends deviceSeq only for events enqueued after the gate opened (every retry keeps its bytes)', () => {
    enqueueSale('sale-1');
    expect(deviceSeqToSend(db, 'term-1', 'sale', 'sale-1')).toBeUndefined(); // gate closed
    openDeviceSeqGate(db, 'term-1', NOW);
    expect(deviceSeqToSend(db, 'term-1', 'sale', 'sale-1')).toBeUndefined(); // at the floor
    enqueueSale('sale-2');
    expect(deviceSeqToSend(db, 'term-1', 'sale', 'sale-2')).toBe(2);
    expect(deviceSeqToSend(db, 'term-1', 'void', 'missing')).toBeUndefined();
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

  it('closing the gate stops deviceSeq and the window; a re-open takes a new floor', () => {
    enqueueSale('sale-1');
    openDeviceSeqGate(db, 'term-1', NOW);
    enqueueSale('sale-2');
    closeDeviceSeqGate(db, 'term-1');
    expect(deviceSeqToSend(db, 'term-1', 'sale', 'sale-2')).toBeUndefined();
    expect(readDeviceSeqWindow(db, 'term-1')).toBeNull();
    openDeviceSeqGate(db, 'term-1', NOW);
    expect(readGateFloor(db, 'term-1')).toBe(2);
  });

  it('never throws: an unreadable database reads as unknown and a failed write is ignored', () => {
    const broken = {
      prepare: () => {
        throw new Error('db closed');
      },
    };
    expect(readLastIssuedSeq(broken)).toBeNull();
    expect(readDeviceSeqWindow(broken, 'term-1')).toBeNull();
    expect(deviceSeqToSend(broken, 'term-1', 'sale', 's')).toBeUndefined();
    expect(() => {
      openDeviceSeqGate(broken, 'term-1', NOW);
    }).not.toThrow();
    expect(() => {
      closeDeviceSeqGate(broken, 'term-1');
    }).not.toThrow();
    expect(readGateFloor(db, null)).toBeNull();
  });
});
