/**
 * RTV-76 — a request whose COMMIT went through but whose answer was lost must not apply twice when it is sent again.
 *
 * Over HTTP on real Postgres (Testcontainers, every migration, the NOBYPASSRLS `app_test` pool), with the real module
 * graph, guards and `IdempotencyModule`: without REDIS_URL its Redis is a no-op, so every claim and replay comes from
 * Postgres. Only cookie authentication is faked. For each route that records stock or money and cannot recognise its own first run:
 *
 *   - the answer to COMMIT is lost once: the same request sent again answers 425 and the effect exists once;
 *   - the COMMIT is refused: the same request sent again records it, once.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import 'reflect-metadata';

import { Module } from '@nestjs/common';
import type request from 'supertest';

import { TransferErpPortModule } from '../../src/erp-sync/erpnext-posting/transfer-erp-port.module';
import { IdempotencyModule } from '../../src/idempotency/idempotency.module';
import { InventoryModule } from '../../src/inventory/inventory.module';
import { PurchasingModule } from '../../src/purchasing/purchasing.module';
import { InventoryOpenQuarantineModule } from '../../src/sales/inventory-open-quarantine.module';
import { InventoryStoreDirectoryModule } from '../../src/stores/inventory-store-directory.module';
import { breakCommitOnce, type BrokenCommit } from '../_helpers/lost-commit';
import { scopedHttpHarness } from '../_helpers/scoped-http-harness';
import { seedPolicyFixture } from '../cash-variance-policy/__support__/policy-fixture';
import { PRODUCT_A_ACTIVE, STORE_A_X, TENANT_A } from '../catalog/__support__/isolation-harness';
import { SES_OWNER_ALL } from '../catalog/erpnext-reconciliation/__support__/read-store-scope';
import { switchWriteOffCheckOff } from '../inventory/__support__/write-off-limit';

@Module({ imports: [InventoryModule, TransferErpPortModule, InventoryStoreDirectoryModule, InventoryOpenQuarantineModule, PurchasingModule, IdempotencyModule] })
class StockAndMoneyModule {}

const h = scopedHttpHarness({
  label: 'RTV-76 lost COMMIT',
  contractId: 'console-purchasing.openapi',
  module: StockAndMoneyModule,
  seed: async (env) => {
    await seedPolicyFixture(env);
    await switchWriteOffCheckOff(env.admin, TENANT_A);
  },
});

const STOCK = `/api/inventory/v1/stores/${STORE_A_X}`;
const BUYING = '/api/v1/purchasing';
const TODAY = new Date().toISOString().slice(0, 10);

let seq = 0;
const nextKey = (): string => ['rtv76', 'key', String((seq += 1)).padStart(8, '0')].join('-');
const send = (path: string, body: object, key = nextKey()): request.Test => h.post(path, SES_OWNER_ALL, body).set('Idempotency-Key', key);

const goods = { tenantProductRef: PRODUCT_A_ACTIVE, quantity: '10', stockingUnit: 'ea', unitCost: '2.5' };

async function created<T>(path: string, body: object): Promise<T> {
  const res = await send(path, body);
  expect({ status: res.status, body: res.body as unknown }).toMatchObject({ status: 201 });
  return res.body as T;
}

const supplier = async (): Promise<string> =>
  (await created<{ supplierId: string }>(`${BUYING}/suppliers`, { name: `RTV-76 supplier ${(seq += 1)}` })).supplierId;
const receiptOf = (supplierId: string): object => ({ supplierId, businessDate: TODAY, lines: [goods] });

interface RouteCase {
  readonly name: string;
  /** A statement only the handler's own transaction runs. */
  readonly marker: string;
  /** Counts the effect: rows of the document, and the stock on hand where the route moves stock. */
  readonly effect: string;
  readonly request: () => Promise<{ path: string; body: object }>;
}

const ON_HAND = `(SELECT COALESCE(sum(quantity), 0) FROM stock_movements WHERE store_id = '${STORE_A_X}' AND tenant_product_ref = '${PRODUCT_A_ACTIVE}')`;
const rows = (table: string): string => `SELECT (SELECT count(*) FROM ${table})::int AS documents, ${ON_HAND}::float AS stock`;

const ROUTES: readonly RouteCase[] = [
  {
    name: 'manual movement',
    marker: 'INSERT INTO stock_movements',
    effect: rows('stock_movements'),
    request: () =>
      Promise.resolve({
        path: `${STOCK}/movements`,
        body: { movementType: 'outbound', quantity: '-1', stockingUnit: 'ea', tenantProductRef: PRODUCT_A_ACTIVE, reason: 'broken' },
      }),
  },
  {
    name: 'immediate count',
    marker: 'INSERT INTO stock_counts',
    effect: rows('stock_counts'),
    request: () => Promise.resolve({ path: `${STOCK}/counts`, body: { tenantProductRef: PRODUCT_A_ACTIVE, countedQuantity: '500', stockingUnit: 'ea' } }),
  },
  {
    name: 'write-off request',
    marker: 'INSERT INTO write_off_requests',
    effect: rows('write_off_requests'),
    request: () =>
      Promise.resolve({
        path: `${STOCK}/write-off-requests`,
        body: {
          lines: [
            { tenantProductRef: PRODUCT_A_ACTIVE, quantity: '1', stockingUnit: 'ea', reason: 'broken', occurredAt: new Date(Date.now() - 60_000).toISOString() },
          ],
        },
      }),
  },
  {
    name: 'goods receipt',
    marker: 'INSERT INTO goods_receipts',
    effect: rows('goods_receipts'),
    request: async () => ({ path: `${BUYING}/stores/${STORE_A_X}/goods-receipts`, body: receiptOf(await supplier()) }),
  },
  {
    name: 'supplier payment',
    marker: 'INSERT INTO supplier_payments',
    effect: rows('supplier_payments'),
    request: async () => {
      const supplierId = await supplier();
      const { receiptId } = await created<{ receiptId: string }>(`${BUYING}/stores/${STORE_A_X}/goods-receipts`, receiptOf(supplierId));
      const { invoiceId } = await created<{ invoiceId: string }>(`${BUYING}/supplier-invoices`, {
        basis: 'receipts',
        supplierId,
        supplierInvoiceNumber: `RTV76-${(seq += 1)}`,
        invoiceDate: TODAY,
        dueDate: TODAY,
        vatApplies: false,
        supplierTotal: '25',
        receiptIds: [receiptId],
      });
      // A part of the bill, so a second run would be accepted.
      return {
        path: `${BUYING}/supplier-payments`,
        body: { supplierId, businessDate: TODAY, method: 'bank_transfer', amount: '5', allocations: [{ invoiceId, amount: '5' }] },
      };
    },
  },
  {
    name: 'supplier return',
    marker: 'INSERT INTO supplier_returns',
    effect: rows('supplier_returns'),
    request: async () => {
      const receipt = await created<{ receiptId: string; lines: { lineRef: string }[] }>(
        `${BUYING}/stores/${STORE_A_X}/goods-receipts`,
        receiptOf(await supplier()),
      );
      return {
        path: `${BUYING}/stores/${STORE_A_X}/supplier-returns`,
        body: { receiptId: receipt.receiptId, businessDate: TODAY, reason: 'damaged', lines: [{ receiptLineRef: receipt.lines[0]!.lineRef, quantity: '1' }] },
      };
    },
  },
];

async function measure(sql: string): Promise<unknown> {
  return (await h.env().admin.query<Record<string, unknown>>(sql)).rows[0];
}

describe('RTV-76 a COMMIT whose answer is lost', () => {
  let commit: BrokenCommit | null = null;
  afterEach(() => {
    commit?.restore();
    commit = null;
  });

  it.each(ROUTES)('$name: sent again, the request answers 425 and the effect exists once', async (route) => {
    if (h.skipped()) return;
    const { path, body } = await route.request();
    const key = nextKey();
    const before = await measure(route.effect);

    commit = breakCommitOnce('lose', route.marker);
    expect((await send(path, body, key)).status).toBe(500);
    expect(commit.broken()).toBe(1);
    const once = await measure(route.effect);
    expect(once).not.toEqual(before);

    const again = await send(path, body, key);
    expect(await measure(route.effect)).toEqual(once);
    expect(again.status).toBe(425);
    expect(again.headers['retry-after']).toBe('2');
  });

  it.each(ROUTES)('$name: after a refused COMMIT the same request is recorded at once', async (route) => {
    if (h.skipped()) return;
    const { path, body } = await route.request();
    const key = nextKey();
    const before = await measure(route.effect);

    commit = breakCommitOnce('refuse', route.marker);
    expect((await send(path, body, key)).status).toBeGreaterThanOrEqual(500);
    expect(commit.broken()).toBe(1);
    expect(await measure(route.effect)).toEqual(before);

    expect((await send(path, body, key)).status).toBe(201);
    const once = await measure(route.effect);
    expect(once).not.toEqual(before);
    // And its answer is replayed from then on.
    expect((await send(path, body, key)).status).toBe(201);
    expect(await measure(route.effect)).toEqual(once);
  });
});
