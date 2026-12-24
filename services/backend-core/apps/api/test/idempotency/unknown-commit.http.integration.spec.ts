/**
 * RTV-76: the database applies a write, but the connection breaks before the answer to COMMIT arrives. The same request sent
 * again must not record the same stock or money a second time.
 *
 * Real Postgres (Testcontainers, every migration, the NOBYPASSRLS pool) and the real modules, guards and claim. Without
 * REDIS_URL nothing is remembered in Redis, so every answer comes from Postgres. Faked are cookie authentication and the
 * lost answer: the COMMIT runs, then its caller gets the error `pg` gives when the connection ends.
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { Module } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type request from 'supertest';

import { TransferErpPortModule } from '../../src/erp-sync/erpnext-posting/transfer-erp-port.module';
import { InventoryModule } from '../../src/inventory/inventory.module';
import { SupplierReturnRequestsModule } from '../../src/purchasing/supplier-return-requests.module';
import { InventoryOpenQuarantineModule } from '../../src/sales/inventory-open-quarantine.module';
import { InventoryStoreDirectoryModule } from '../../src/stores/inventory-store-directory.module';
import { VouchersAdminModule } from '../../src/vouchers-admin/vouchers-admin.module';
import { seedPolicyFixture } from '../cash-variance-policy/__support__/policy-fixture';
import { PRODUCT_A_ACTIVE, STORE_A_X, STORE_A_Y, TENANT_A } from '../catalog/__support__/isolation-harness';
import { SES_OWNER_ALL } from '../catalog/erpnext-reconciliation/__support__/read-store-scope';
import { switchWriteOffCheckOff } from '../inventory/__support__/write-off-limit';
import { scopedHttpHarness } from '../_helpers/scoped-http-harness';

const INVENTORY = '/api/inventory/v1';
const PURCHASING = '/api/v1/purchasing';
const TODAY = new Date().toISOString().slice(0, 10);

@Module({
  imports: [
    InventoryModule,
    SupplierReturnRequestsModule,
    VouchersAdminModule,
    TransferErpPortModule,
    InventoryStoreDirectoryModule,
    InventoryOpenQuarantineModule,
  ],
})
class StockAndMoneyModule {}

const h = scopedHttpHarness({
  label: 'RTV-76 unknown commit',
  contractId: 'console-purchasing.openapi',
  module: StockAndMoneyModule,
  seed: async (env) => {
    await seedPolicyFixture(env);
    await switchWriteOffCheckOff(env.admin, TENANT_A);
  },
});

type Body = Record<string, unknown>;

const send = (path: string, body: object, key: string = randomUUID()): request.Test =>
  h.post(path, SES_OWNER_ALL, body).set('Idempotency-Key', key);
async function made(path: string, body: object): Promise<Body> {
  const res = await send(path, body);
  if (res.status >= 300) throw new Error(`${path} answered ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body as Body;
}
const sql = async <T>(text: string, values: unknown[] = []): Promise<T> => (await h.env().admin.query(text, values)).rows[0] as T;

const connectionLost = () => new Error('Connection terminated unexpectedly');
const refused = () => Object.assign(new Error('could not serialize access'), { severity: 'ERROR', code: '40001' });

/** Run `work` while the COMMIT of the first transaction that writes to `table` answers with `error`. */
async function failingCommit<T>(table: string, applied: boolean, error: () => Error, work: () => PromiseLike<T>): Promise<T> {
  const pool = h.env().app as unknown as { connect: (callback?: unknown) => Promise<PoolClient> };
  const connect = pool.connect;
  let armed = true;
  pool.connect = async (callback) => {
    // `pool.query` connects with a callback; it never runs in a transaction.
    if (callback !== undefined) return connect.call(pool, callback);
    const client = await connect.call(pool);
    const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
    let wrote = false;
    (client as { query: unknown }).query = async (...args: unknown[]) => {
      const text = String((args[0] as { text?: string }).text ?? args[0]);
      if (text.includes(`INSERT INTO ${table}`)) wrote = true;
      if (!armed || !wrote || text !== 'COMMIT') return query(...args);
      armed = false;
      await query(applied ? 'COMMIT' : 'ROLLBACK');
      throw error();
    };
    const release = client.release.bind(client);
    client.release = (err) => {
      (client as { query: unknown }).query = query;
      release(err);
    };
    return client;
  };
  try {
    const result = await work();
    if (armed) throw new Error(`no transaction wrote to ${table}`);
    return result;
  } finally {
    pool.connect = connect;
  }
}

const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const line = { tenantProductRef: PRODUCT_A_ACTIVE, quantity: '4', stockingUnit: 'ea' };
const supplier = async () => (await made(`${PURCHASING}/suppliers`, { name: `Supplier ${randomUUID()}` }))['supplierId'];
const receiptBody = async () => ({ supplierId: await supplier(), businessDate: TODAY, lines: [{ ...line, unitCost: '5' }] });
const receipt = async () => {
  const body = await made(`${PURCHASING}/stores/${STORE_A_X}/goods-receipts`, await receiptBody());
  return body as { receiptId: string; supplierId: string; lines: { lineRef: string }[] };
};

async function onTheWay(): Promise<{ id: string; lines: { id: string }[] }> {
  const { admin } = h.env();
  await admin.query(`UPDATE tenant_inventory_settings SET shipment_transfers_enabled = true WHERE tenant_id = $1`, [TENANT_A]);
  await admin.query(
    `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref)
     SELECT gen_random_uuid(), $1, v.store_id, v.purpose, v.ref
       FROM (VALUES ($2::uuid, 'stock', 'X - T'), ($3::uuid, 'stock', 'Y - T'), (NULL, 'transit', 'Transit - T')) AS v(store_id, purpose, ref)
     ON CONFLICT DO NOTHING`,
    [TENANT_A, STORE_A_X, STORE_A_Y],
  );
  await admin.query(
    `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
     SELECT gen_random_uuid(), $1, $2::uuid, $2::text, 'confirmed', 'manual', $1, now()
      WHERE NOT EXISTS (SELECT 1 FROM erpnext_item_map WHERE tenant_id = $1 AND tenant_product_id = $2::uuid)`,
    [TENANT_A, PRODUCT_A_ACTIVE],
  );
  const base = `${INVENTORY}/shipment-transfers`;
  const { id } = await made(base, {
    sourceStoreId: STORE_A_X, destinationStoreId: STORE_A_Y, reason: null, lines: [{ ...line, quantity: '10', trackingIdentityId: null }],
  });
  await made(`${base}/${String(id)}/approve`, { reservationExpiresAt: day(1) });
  return (await made(`${base}/${String(id)}/dispatch`, { note: null })) as { id: string; lines: { id: string }[] };
}

interface Case {
  readonly name: string;
  /** What the route records, one row for each run. */
  readonly table: string;
  readonly request: () => Promise<{ path: string; body: object }>;
}

const store = `${INVENTORY}/stores/${STORE_A_X}`;
const CASES: readonly Case[] = [
  {
    name: 'a manual movement',
    table: 'stock_movements',
    request: async () => ({ path: `${store}/movements`, body: { ...line, movementType: 'inbound', reason: 'found' } }),
  },
  {
    name: 'an immediate count',
    table: 'stock_counts',
    request: async () => ({
      path: `${store}/counts`,
      body: { tenantProductRef: PRODUCT_A_ACTIVE, countedQuantity: '500', stockingUnit: 'ea' },
    }),
  },
  {
    name: 'a write-off',
    table: 'write_off_requests',
    request: async () => ({
      path: `${store}/write-off-requests`,
      body: { lines: [{ ...line, quantity: '1', reason: 'damaged', occurredAt: new Date().toISOString() }] },
    }),
  },
  {
    name: 'a goods receipt',
    table: 'goods_receipts',
    request: async () => ({ path: `${PURCHASING}/stores/${STORE_A_X}/goods-receipts`, body: await receiptBody() }),
  },
  {
    name: 'a supplier return',
    table: 'supplier_returns',
    request: async () => {
      const { receiptId, lines } = await receipt();
      return {
        path: `${PURCHASING}/stores/${STORE_A_X}/supplier-returns`,
        body: { receiptId, businessDate: TODAY, reason: 'damaged', note: 'broken', lines: [{ receiptLineRef: lines[0]!.lineRef, quantity: '1' }] },
      };
    },
  },
  {
    name: 'a supplier return that may need approval',
    table: 'write_off_requests',
    request: async () => {
      const { receiptId, lines } = await receipt();
      return {
        path: `${PURCHASING}/stores/${STORE_A_X}/supplier-return-requests`,
        body: {
          receiptId, businessDate: TODAY, reason: 'damaged', note: 'broken', goodsLeft: false,
          lines: [{ receiptLineRef: lines[0]!.lineRef, quantity: '1' }],
        },
      };
    },
  },
  {
    name: 'a supplier payment',
    table: 'supplier_payments',
    request: async () => {
      const { receiptId, supplierId } = await receipt();
      const { invoiceId } = await made(`${PURCHASING}/supplier-invoices`, {
        basis: 'receipts', supplierId, supplierInvoiceNumber: randomUUID(), invoiceDate: TODAY, dueDate: TODAY, vatApplies: false,
        supplierTotal: '20.00', receiptIds: [receiptId],
      });
      return {
        path: `${PURCHASING}/supplier-payments`,
        body: { supplierId, businessDate: TODAY, method: 'bank_transfer', amount: '5.00', allocations: [{ invoiceId, amount: '5.00' }] },
      };
    },
  },
  {
    name: 'a voucher',
    table: 'vouchers',
    request: async () => ({ path: '/api/v1/vouchers', body: { count: 1, amount_minor: 5000, applies_to_all_stores: true } }),
  },
  {
    name: 'goods received from a transfer',
    table: 'shipment_transfer_receipts',
    request: async () => {
      const transfer = await onTheWay();
      return {
        path: `${INVENTORY}/shipment-transfers/${transfer.id}/receipts`,
        body: { lines: [{ transferLineId: transfer.lines[0]!.id, quantity: '4', disposition: 'sellable', stockLocationId: null }], note: null },
      };
    },
  },
];

describe.each(CASES)('$name', ({ table, request: prepare }) => {
  const rows = async () => (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).n;

  it('is recorded once when the answer to COMMIT is lost and the request is sent again', async () => {
    if (h.skipped()) return;
    const { path, body } = await prepare();
    const before = await rows();
    const key = randomUUID();
    expect((await failingCommit(table, true, connectionLost, () => send(path, body, key))).status).toBe(500);
    expect(await rows()).toBe(before + 1);
    expect((await send(path, body, key)).status).toBe(425);
    expect(await rows()).toBe(before + 1);
  });

  it('is recorded by the second try when the database refused the first COMMIT', async () => {
    if (h.skipped()) return;
    const { path, body } = await prepare();
    const before = await rows();
    const key = randomUUID();
    expect((await failingCommit(table, false, refused, () => send(path, body, key))).status).toBeGreaterThanOrEqual(400);
    expect(await rows()).toBe(before);
    expect((await send(path, body, key)).status).toBe(201);
    expect(await rows()).toBe(before + 1);
  });
});
