/**
 * RTV-59 — the purchase order routes over HTTP against real Postgres (Testcontainers, every migration, the NOBYPASSRLS
 * `app_test` pool), the real module graph and guards, and the real `IdempotencyInterceptor` over a fake Redis. Only
 * cookie authentication is faked.
 *
 *   - every route answers with a body of its contract schema and `Cache-Control: no-store`;
 *   - a write needs its Idempotency-Key, and an identical retry still answers after the switch went off;
 *   - unknown keys, wrong types and out-of-range values are 400; the setting takes no key;
 *   - a store_manager reads the switch but cannot change it; staff reach nothing.
 *
 * The rules of an order are proven in `purchase-orders.db.spec.ts`.
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import 'reflect-metadata';

import type request from 'supertest';

import { PurchasingModule } from '../../src/purchasing/purchasing.module';
import { idempotencyProviders } from '../_helpers/idempotency-providers';
import { scopedHttpHarness } from '../_helpers/scoped-http-harness';
import { SES_MANAGER, SES_STAFF, seedPolicyFixture } from '../cash-variance-policy/__support__/policy-fixture';
import { PRODUCT_A_ACTIVE, STORE_A_X } from '../catalog/__support__/isolation-harness';
import { SES_OWNER_ALL, SES_OWNER_SPEC } from '../catalog/erpnext-reconciliation/__support__/read-store-scope';

const BASE = '/api/v1/purchasing';
const ORDERS = `${BASE}/stores/${STORE_A_X}/purchase-orders`;
const RECEIPTS = `${BASE}/stores/${STORE_A_X}/goods-receipts`;
const SETTING = `${BASE}/settings/purchase-orders`;
const TODAY = new Date().toISOString().slice(0, 10);

const h = scopedHttpHarness({
  label: 'RTV-59 purchase orders',
  contractId: 'console-purchasing.openapi',
  module: PurchasingModule,
  seed: seedPolicyFixture,
  providers: idempotencyProviders(),
});

let seq = 0;
const nextKey = (): string => `rtv59-key-${String((seq += 1)).padStart(8, '0')}`;
const write = (path: string, body: object, key = nextKey(), session = SES_OWNER_ALL): request.Test =>
  h.post(path, session, body).set('Idempotency-Key', key);
const codeOf = (res: request.Response): unknown => [res.status, (res.body as { error?: { code?: string } }).error?.code];

// The seed stocks this product in `ea`.
const line = { tenantProductRef: PRODUCT_A_ACTIVE, quantity: '10', stockingUnit: 'ea', unitCost: '2.5' };
let supplierId = '';
const order = (patch: object = {}): object => ({ supplierId, orderDate: TODAY, lines: [line], ...patch });

function answers(res: request.Response, status: number, schema: string): void {
  expect({ status: res.status, cache: res.headers['cache-control'] }).toEqual({ status, cache: 'no-store' });
  h.conforms(schema, res.body);
}

describe('RTV-59 purchase orders over HTTP', () => {
  it('the switch: off at first, set without a key by an owner with all-store access only', async () => {
    if (h.skipped()) return;
    answers(await h.get(SETTING, SES_MANAGER), 200, 'PurchaseOrdersSetting');
    expect((await h.get(ORDERS, SES_OWNER_ALL)).status).toBe(404);
    expect((await h.put(SETTING, SES_MANAGER, { enabled: true })).status).toBe(404);
    expect((await h.put(SETTING, SES_OWNER_SPEC, { enabled: true })).status).toBe(404);
    expect((await h.get(SETTING, SES_STAFF)).status).toBe(404);
    for (const body of [{}, { enabled: 'true' }, { enabled: true, note: 'x' }]) {
      expect(codeOf(await h.put(SETTING, SES_OWNER_ALL, body))).toEqual([400, 'validation_error']);
    }
    expect((await h.get(SETTING, SES_MANAGER)).body).toEqual({ enabled: false, changedAt: null, changedBy: null });
    const on = await h.put(SETTING, SES_OWNER_ALL, { enabled: true });
    answers(on, 200, 'PurchaseOrdersSetting');
    expect(on.body).toMatchObject({ enabled: true });
  });

  it('records, lists, reads, receives, closes and cancels', async () => {
    if (h.skipped()) return;
    supplierId = ((await write(`${BASE}/suppliers`, { name: 'HTTP supplier' })).body as { supplierId: string }).supplierId;
    const created = await write(ORDERS, order(), nextKey(), SES_MANAGER);
    answers(created, 201, 'PurchaseOrder');
    const { orderId, lines } = created.body as { orderId: string; lines: { lineRef: string }[] };
    answers(await h.get(`${ORDERS}`, SES_MANAGER, { view: 'on_the_way', supplierId }), 200, 'PurchaseOrderPage');
    answers(await h.get(`${BASE}/purchase-orders/${orderId}`, SES_MANAGER), 200, 'PurchaseOrder');

    const receipt = {
      supplierId,
      businessDate: TODAY,
      purchaseOrderId: orderId,
      lines: [{ ...line, quantity: '11', orderLineRef: lines[0]!.lineRef }],
    };
    const over = await write(RECEIPTS, receipt);
    expect(codeOf(over)).toEqual([422, 'receipt_exceeds_order']);
    h.conforms('Error', over.body);
    expect((over.body as { error: { details: unknown } }).error.details).toEqual([
      { orderLineRef: lines[0]!.lineRef, leftQuantity: '10.0000', extraQuantity: '1.0000' },
    ]);
    answers(await write(RECEIPTS, { ...receipt, lines: [{ ...receipt.lines[0], quantity: '4' }] }), 201, 'GoodsReceipt');
    const closed = await write(`${BASE}/purchase-orders/${orderId}/close`, {});
    answers(closed, 200, 'PurchaseOrder');
    expect(closed.body).toMatchObject({ status: 'closed' });

    const second = ((await write(ORDERS, order())).body as { orderId: string }).orderId;
    const cancelled = await write(`${BASE}/purchase-orders/${second}/cancel`, {});
    answers(cancelled, 200, 'PurchaseOrder');
    expect(cancelled.body).toMatchObject({ status: 'cancelled' });
  });

  it('refuses a malformed request', async () => {
    if (h.skipped()) return;
    const bad = [
      order({ note: 'x' }),
      order({ supplierId: 'x' }),
      order({ orderDate: '2026-02-30' }),
      order({ expectedDate: null }),
      order({ lines: [] }),
      order({ lines: Array.from({ length: 201 }, () => line) }),
      order({ lines: [{ ...line, quantity: 10 }] }),
      order({ lines: [{ ...line, quantity: '0' }] }),
      order({ lines: [{ ...line, orderLineRef: supplierId }] }),
    ];
    for (const body of bad) expect(codeOf(await write(ORDERS, body))).toEqual([400, 'validation_error']);
    expect((await h.post(ORDERS, SES_OWNER_ALL, order())).status).toBe(400);
    expect((await h.get(ORDERS, SES_OWNER_ALL, { view: 'open' })).status).toBe(400);
    expect((await h.get(ORDERS, SES_OWNER_ALL, { pageToken: 'x' })).status).toBe(400);
    expect((await write(ORDERS, order(), nextKey(), SES_STAFF)).status).toBe(404);
    // A direct invoice cannot name an order line.
    const invoice = {
      supplierId,
      storeId: STORE_A_X,
      businessDate: TODAY,
      supplierInvoiceNumber: 'INV-1',
      basis: 'direct',
      lines: [{ ...line, orderLineRef: supplierId }],
    };
    expect((await write(`${BASE}/supplier-invoices`, invoice)).status).toBe(400);
  });

  it('answers an identical retry after the switch went off, and refuses a new request', async () => {
    if (h.skipped()) return;
    const key = nextKey();
    const body = order();
    const first = await write(ORDERS, body, key);
    const orderId = (first.body as { orderId: string }).orderId;
    expect(codeOf(await h.put(SETTING, SES_OWNER_ALL, { enabled: false }))).toEqual([409, 'purchase_orders_open']);
    const cancelKey = nextKey();
    const cancelled = await write(`${BASE}/purchase-orders/${orderId}/cancel`, {}, cancelKey);
    expect((await h.put(SETTING, SES_OWNER_ALL, { enabled: false })).status).toBe(200);
    const again = await write(ORDERS, body, key);
    expect([again.status, again.body]).toEqual([201, first.body]);
    const cancelledAgain = await write(`${BASE}/purchase-orders/${orderId}/cancel`, {}, cancelKey);
    expect([cancelledAgain.status, cancelledAgain.body]).toEqual([200, cancelled.body]);
    expect((await write(ORDERS, body)).status).toBe(404);
  });
});
