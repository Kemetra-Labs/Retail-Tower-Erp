/**
 * RTV-24: the number a sale is given reaches the REQUEST BODY, a retry never changes its bytes, and
 * a till upgraded from a build that dropped the numbers recovers. The real engine, the real client
 * and the real migrations run here; only `fetch` is a stub.
 */
import initSqlJs, { type Database as SqlJsDatabase, type SqlJsStatic } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { MIGRATIONS_DIR } from '../../db/__tests__/__helpers__/migrated-db.js';
import { bindMigrationsDb, readMigrationsFromDisk, runMigrations } from '../../db/migrate.js';
import { bindQuarantineUploadStore } from '../../quarantine-upload/quarantine-upload-store.js';
import { bindSalesRepository } from '../../sales/repositories/sales.repository.js';
import {
  handleFor,
  seedOutbox,
  seedSale,
} from '../../sales-sync/__tests__/__helpers__/sales-sync-fixture.js';
import { createSaleSyncClient } from '../../sales-sync/create-sale-sync-client.js';
import { createSaleSyncEngine } from '../../sales-sync/sale-sync-engine.js';
import { createSaleSyncStateRepo } from '../../sales-sync/sale-sync-state-repo.js';
import {
  DeviceSeqHeldError,
  closeDeviceSeqGate,
  deviceSeqToSend,
  openDeviceSeqGate,
  readDeviceSeqWindow,
  sentDeviceSeq,
} from '../device-seq.js';
import { createSaleQueueReader } from '../heartbeat-facts.js';

const CUTOFF_MIGRATION = '0078_device_seq_sale_cutoff';
const AT = '2026-12-23T10:00:00.000Z';
const USER = '0190a3c4-0000-7000-8000-00000000000a';
const SALE_REF = '0190a3c4-0000-7000-8000-0000000000ff';
const SCOPE = { tenantId: 'tenant-1', branchId: 'branch-1', terminalId: 'term-1' };

let SQL: SqlJsStatic;
let sql: SqlJsDatabase;
let db: ReturnType<typeof handleFor>;
let minute: number;

beforeAll(async () => {
  SQL = await initSqlJs();
});
beforeEach(() => {
  sql = new SQL.Database();
  sql.exec('PRAGMA foreign_keys = ON;');
  db = handleFor(sql);
  minute = 0;
});
afterEach(() => {
  sql.close();
});

function migrate(before?: string): void {
  const files = readMigrationsFromDisk(MIGRATIONS_DIR);
  runMigrations({
    db: bindMigrationsDb(db),
    files: before === undefined ? files : files.filter((f) => f.name < before),
  });
}

function enqueueSale(saleId: string, terminalId = 'term-1'): void {
  seedSale(sql, { sale_id: saleId, terminal_id: terminalId });
  seedOutbox(sql, { sale_id: saleId, terminal_id: terminalId });
}

/** What a build before 0078 stored on a sale's first send: "sent with its number". */
function recordOldBuildSend(saleId: string): void {
  sql.run(
    `INSERT INTO device_seq_sends (event_kind, event_id, device_seq, decided_at)
     SELECT event_kind, event_id, device_seq, ? FROM device_event_seqs
      WHERE event_kind = 'sale' AND event_id = ?`,
    [AT, saleId],
  );
}

interface Sent {
  readonly key: string;
  readonly body: string;
}
interface Run {
  readonly path?: 'envelope' | 'device';
  readonly status?: number | 'offline';
  readonly bootId?: string;
  /** false = the body as it was before RTV-24 (no number is ever asked for). */
  readonly numbered?: boolean;
}

/** One start of the app and one drain, an hour after the last one (past every backoff). */
async function drain(run: Run = {}): Promise<Sent[]> {
  const { path = 'envelope', status = 201, bootId, numbered = true } = run;
  minute += 60;
  const now = new Date(Date.parse(AT) + minute * 60_000).toISOString();
  const sent: Sent[] = [];
  const client = createSaleSyncClient({
    baseUrl: 'https://example.invalid',
    fetch: (_url, init) => {
      const headers = init?.headers as Record<string, string>;
      sent.push({ key: headers['Idempotency-Key'] ?? '', body: init?.body as string });
      if (status === 'offline') return Promise.reject(new Error('offline'));
      return Promise.resolve(new Response(JSON.stringify({ saleRef: SALE_REF }), { status }));
    },
    getOperatorToken: () => (path === 'envelope' ? 'envelope-token' : null),
    getDeviceToken: () => Promise.resolve('device-token'),
    currentTerminalId: () => 'term-1',
  });
  const engine = createSaleSyncEngine({
    client,
    stateRepo: createSaleSyncStateRepo(db),
    salesRepo: bindSalesRepository(db),
    tenantId: 'tenant-1',
    branchId: 'branch-1',
    resolveTerminalId: () => 'term-1',
    getOperatorToken: () => (path === 'envelope' ? 'envelope-token' : null),
    ...(path === 'device'
      ? {
          hasDeviceCredential: () => true,
          sellingUsers: {
            resolve: (sales) =>
              new Map(sales.map((s) => [s.sale_id, { kind: 'device', operatorUserId: USER }])),
            forget: () => undefined,
          },
        }
      : {}),
    now: () => now,
    backoff: { baseMs: 1000, maxMs: 300_000 },
    ...(numbered
      ? {
          deviceSeqFor: (saleId: string) =>
            deviceSeqToSend(db, 'term-1', 'sale', saleId, bootId === undefined ? {} : { bootId }),
        }
      : {}),
  });
  const admission = engine.runTickOnce();
  if (admission.kind === 'started') await admission.completed;
  return sent;
}

const seqOf = (sent: Sent | undefined): unknown =>
  (JSON.parse(sent?.body ?? '{}') as { deviceSeq?: unknown }).deviceSeq;

describe.each(['envelope', 'device'] as const)('the sale request body (%s path)', (path) => {
  it('carries the number the sale was given', async () => {
    migrate();
    openDeviceSeqGate(db, 'term-1', AT);
    enqueueSale('sale-1');
    const sent = await drain({ path });
    expect(sent).toHaveLength(1);
    expect(seqOf(sent[0])).toBe(1);
  });

  it('without a number, is byte-identical to the body before RTV-24', async () => {
    migrate();
    enqueueSale('sale-1'); // the gate is closed
    const sent = await drain({ path, status: 503 });
    const before =
      '{"sourceSystem":"pos-pulse","externalId":"pos-pulse:handoff-sale-1","currencyCode":"EGP",' +
      '"posTotal":"15.00","occurredAt":"2026-06-07T10:00:00.000Z","lines":[{"lineName":"Panadol",' +
      '"unitPrice":"15.00","currencyCode":"EGP","quantity":"1","lineAmount":"15.00","unit":"unit"}]';
    const claim = path === 'device' ? `,"operatorUserId":"${USER}"` : '';
    expect(sent.map((s) => s.body)).toEqual([`${before}${claim}}`]);
  });

  it.each([425, 503, 'offline'] as const)(
    'a retry after %s sends the same bytes, also after a restart and a gate that closed',
    async (status) => {
      migrate();
      openDeviceSeqGate(db, 'term-1', AT, 'run-1');
      enqueueSale('sale-1');
      const [first] = await drain({ path, status, bootId: 'run-1' });
      expect(seqOf(first)).toBe(1);

      expect(await drain({ path, status, bootId: 'run-2' })).toEqual([]); // held until confirmed
      closeDeviceSeqGate(db, 'term-1');
      expect(await drain({ path, status, bootId: 'run-2' })).toEqual([]);
      openDeviceSeqGate(db, 'term-1', AT, 'run-2');
      expect(await drain({ path, status, bootId: 'run-2' })).toEqual([first]);
    },
  );

  it('a sale first sent by the old build is retried with its original bytes', async () => {
    migrate(CUTOFF_MIGRATION);
    openDeviceSeqGate(db, 'term-1', AT, 'old-run');
    enqueueSale('sale-1');
    recordOldBuildSend('sale-1');
    const [original] = await drain({ path, status: 503, numbered: false });
    expect(seqOf(original)).toBeUndefined();

    migrate();
    enqueueSale('sale-2');
    // Before this run's first heartbeat reply: the old sale goes, the new one waits.
    expect(await drain({ path, status: 503, bootId: 'new-run' })).toEqual([original]);
    openDeviceSeqGate(db, 'term-1', AT, 'new-run');
    const both = await drain({ path, status: 503, bootId: 'new-run' });
    expect(both[0]).toEqual(original);
    expect(both.map(seqOf)).toEqual([undefined, 2]);
    // A gate closed and opened again moves its floor above both; neither body changes.
    closeDeviceSeqGate(db, 'term-1');
    openDeviceSeqGate(db, 'term-1', AT, 'new-run');
    expect(await drain({ path, status: 503, bootId: 'new-run' })).toEqual(both);
  });
});

describe('RTV-51: the number a quarantined sale carries', () => {
  it.each([400, 409, 403])('is the one its refused request carried (%i)', async (status) => {
    migrate();
    openDeviceSeqGate(db, 'term-1', AT);
    enqueueSale('sale-1');
    const sent = await drain({ path: 'device', status });
    expect(createSaleSyncStateRepo(db).read('sale-1')?.sync_status).toBe('dead_letter');
    expect(sentDeviceSeq(db, 'sale', 'sale-1')).toBe(seqOf(sent[0]));
    expect(sentDeviceSeq(db, 'sale', 'sale-1')).toBe(1);
    // Also after the gate closed or moved: it is a fact about the request that was sent.
    closeDeviceSeqGate(db, 'term-1');
    expect(sentDeviceSeq(db, 'sale', 'sale-1')).toBe(1);
  });

  it('is absent when the request carried none, or the sale was never sent', async () => {
    migrate();
    enqueueSale('sale-1'); // the gate is closed
    await drain({ status: 400 });
    enqueueSale('sale-2');
    expect(sentDeviceSeq(db, 'sale', 'sale-1')).toBeUndefined();
    expect(sentDeviceSeq(db, 'sale', 'sale-2')).toBeUndefined();
  });

  it('is absent for a sale an older build recorded as numbered but sent without its number', () => {
    migrate(CUTOFF_MIGRATION);
    openDeviceSeqGate(db, 'term-1', AT);
    enqueueSale('sale-1');
    recordOldBuildSend('sale-1');
    migrate();
    expect(sentDeviceSeq(db, 'sale', 'sale-1')).toBeUndefined();
  });

  it('throws when it cannot be read, so the upload waits instead of losing the number', () => {
    migrate();
    enqueueSale('sale-1');
    const failing = {
      prepare: (text: string) => {
        if (text.includes('FROM device_seq_sends')) throw new Error('disk I/O error');
        return db.prepare(text);
      },
    };
    expect(() => sentDeviceSeq(failing, 'sale', 'sale-1')).toThrow(DeviceSeqHeldError);
  });
});

describe('a till upgraded from a build that dropped the numbers', () => {
  /** Two sales captured without their numbers: the window (0, 2] can never be complete. */
  async function upgradeWithLostNumbers(): Promise<void> {
    migrate(CUTOFF_MIGRATION);
    openDeviceSeqGate(db, 'term-1', AT);
    for (const id of ['sale-1', 'sale-2']) {
      enqueueSale(id);
      recordOldBuildSend(id);
    }
    await drain({ numbered: false });
    migrate();
  }
  const window = () => readDeviceSeqWindow(db, 'term-1');
  const queue = () =>
    createSaleQueueReader({
      stateRepo: createSaleSyncStateRepo(db),
      tenantId: SCOPE.tenantId,
      branchId: SCOPE.branchId,
      currentTerminalId: () => SCOPE.terminalId,
      discountCaptureSupported: true,
      readUploadedQuarantine: (scope) => bindQuarantineUploadStore(db).countUploaded(scope),
    })();
  const setQuarantine = (saleId: string, state: 'uploaded' | 'pending' | 'refused'): void => {
    sql.run(
      `UPDATE sale_sync_state SET sync_status = 'dead_letter', last_error_category = 'permanent'
        WHERE sale_id = ?`,
      [saleId],
    );
    sql.run(
      `INSERT INTO sale_quarantine_upload
         (sale_id, tenant_id, branch_id, state, next_attempt_at, created_at, updated_at)
       VALUES (?, 'tenant-1', 'branch-1', ?, ?, ?, ?)`,
      [saleId, state, AT, AT, AT],
    );
  };

  it('reports a window that starts above the lost numbers, and new sales fill it', async () => {
    await upgradeWithLostNumbers();
    expect(window()).toEqual({ pairingFloor: 2, lastIssued: 2 });
    enqueueSale('sale-3');
    expect(window()).toEqual({ pairingFloor: 2, lastIssued: 3 }); // a gap until it is sent
    expect(queue()?.pending).toBe(1);
    expect((await drain()).map(seqOf)).toEqual([3]);
    expect(queue()?.pending).toBe(0);
  });

  it('a sale left unsent by the old build still keeps the queue count above zero', async () => {
    migrate(CUTOFF_MIGRATION);
    openDeviceSeqGate(db, 'term-1', AT);
    enqueueSale('sale-1');
    migrate();
    expect(window()).toEqual({ pairingFloor: 1, lastIssued: 1 });
    expect(queue()?.pending).toBe(1);
    expect((await drain()).map(seqOf)).toEqual([undefined]);
    expect(queue()?.pending).toBe(0);
  });

  it('RTV-51: an old sale uploaded to the quarantine no longer holds the window, repaired or not', async () => {
    // Backend-Core keeps the cut closed while the item is open (RTV-33); a repair or a write-off
    // there never changes this till's upload row, so the row must not hold the window.
    await upgradeWithLostNumbers();
    setQuarantine('sale-2', 'uploaded');
    expect(queue()).toMatchObject({ pending: 0, deadLetter: 0 });
    expect(window()).toEqual({ pairingFloor: 2, lastIssued: 2 });
  });

  it.each(['pending', 'refused'] as const)(
    'an old sale whose quarantine upload is %s is still in the queue counts, so the window moves on',
    async (state) => {
      await upgradeWithLostNumbers();
      setQuarantine('sale-2', state);
      expect(queue()?.deadLetter).toBe(1);
      expect(window()).toEqual({ pairingFloor: 2, lastIssued: 2 });
    },
  );

  it('a re-pairing keeps the higher of its own floor and the cutoff', async () => {
    await upgradeWithLostNumbers();
    enqueueSale('sale-3');
    openDeviceSeqGate(db, 'term-2', AT);
    expect(readDeviceSeqWindow(db, 'term-2')).toEqual({ pairingFloor: 3, lastIssued: 3 });
  });

  it('a refused cashier claim put back in the queue keeps the bytes of its first send', async () => {
    migrate(CUTOFF_MIGRATION);
    openDeviceSeqGate(db, 'term-1', AT);
    enqueueSale('sale-1');
    recordOldBuildSend('sale-1');
    const [old] = await drain({ path: 'device', status: 403, numbered: false });
    migrate();
    enqueueSale('sale-2');
    const [fresh] = await drain({ path: 'device', status: 403 });
    expect(seqOf(fresh)).toBe(2);
    expect(createSaleSyncStateRepo(db).resetCashierClaimRefused(SCOPE, AT)).toBe(2);
    expect(await drain({ path: 'device' })).toEqual([old, fresh]);
  });

  it('numbers of voids and returns below the cutoff are still sent: that build did send them', () => {
    migrate(CUTOFF_MIGRATION);
    openDeviceSeqGate(db, 'term-1', AT);
    for (const kind of ['void', 'return'] as const) {
      sql.run(
        `INSERT INTO device_event_seqs (event_kind, event_id, terminal_id, issued_at)
         VALUES (?, 'e-1', 'term-1', ?)`,
        [kind, AT],
      );
    }
    migrate();
    expect(deviceSeqToSend(db, 'term-1', 'void', 'e-1')).toBe(1);
    expect(deviceSeqToSend(db, 'term-1', 'return', 'e-1')).toBe(2);
  });

  it('a sale enqueued before 0074 has no number and is sent without one', async () => {
    migrate('0074_device_event_seq');
    enqueueSale('sale-1');
    migrate();
    openDeviceSeqGate(db, 'term-1', AT);
    expect((await drain()).map(seqOf)).toEqual([undefined]);
  });

  it.each(['device_event_seqs', 'device_seq_sale_cutoff'])(
    'holds an old sale while %s cannot be read, and never sends its recorded number',
    async (table) => {
      await upgradeWithLostNumbers();
      const failing = {
        prepare: (text: string) => {
          if (text.includes(`FROM ${table}`)) throw new Error('disk I/O error');
          return db.prepare(text);
        },
      };
      expect(() => deviceSeqToSend(failing, 'term-1', 'sale', 'sale-1')).toThrow(
        DeviceSeqHeldError,
      );
      expect(readDeviceSeqWindow(failing, 'term-1')).toBeNull();
    },
  );
});
