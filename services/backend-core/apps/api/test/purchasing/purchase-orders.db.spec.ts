/**
 * RTV-59 — `PurchaseOrderService` and receiving against an order, against real Postgres (Testcontainers, every migration
 * including 0168, the NOBYPASSRLS `app_test` pool, so the FORCE RLS policies decide). Bodies are checked against
 * console-purchasing.openapi.yaml.
 *
 *   - the switch: off by default; who may change it and see who changed it; audited only when it changes; not off while
 *     an order of a store that is not deleted still expects goods; off leaves receipts unchanged;
 *   - an order: recorded, listed, read, cancelled, closed; it moves no stock and posts nothing; every refusal;
 *   - receiving: counts towards the lines, extra goods only when accepted, the refusals in the contract's order, and
 *     nothing written for a refusal;
 *   - what a receipt posts says nothing about its order;
 *   - at once: two receipts, a close and a receipt in both orders, the switch and a new order;
 *   - access: another tenant, a store out of scope, a non-member, a suspended and a deleted store.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import 'reflect-metadata';

import { HttpException } from '@nestjs/common';
import { Pool } from 'pg';

import type { MembershipRepository, ResolvedContext } from '../../src/context';
import { PurchaseOrderService } from '../../src/purchasing/purchase-orders.service';
import { purchasePayloadHash, purchaseReceiptBody } from '../../src/purchasing/purchasing.posting';
import { PurchasingService, type CreateReceiptInput, type PurchasingCaller } from '../../src/purchasing/purchasing.service';
import { olderReturnRoute, setNoWriteOffLimit } from './__older-return-route';
import { startPgEnvOrSkip } from '../_helpers/device-module-app';
import { stopPgEnv, type PgTestEnv } from '../_helpers/postgres-container';
import { schemaChecker } from '../_helpers/scoped-http-harness';
import {
  PRODUCT_A_ACTIVE,
  PRODUCT_A_RETIRED,
  PRODUCT_B_ACTIVE,
  STORE_A_X,
  STORE_A_Y,
  STORE_B_X,
  TENANT_A,
  TENANT_B,
  seedCatalogIsolationFixture,
} from '../catalog/__support__/isolation-harness';

const OWNER_A = '0a000000-0000-7000-8000-000000005901';
const OWNER_B = '0b000000-0000-7000-8000-000000005902';
const THIRD_PRODUCT = '0a000000-0000-7000-8000-000000005903';
const BATCH_PRODUCT = '0a000000-0000-7000-8000-000000005904';
const UNKNOWN = '0a000000-0000-7000-8000-0000000059ff';
const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const TODAY = day(0);

let env: PgTestEnv | null = null;
let admin: Pool;
let supplier = '';
let seq = 0;
/** The audit log is append-only: a test counts what it wrote itself. */
let auditMark = new Date();

const skipped = (): boolean => env === null;
const conforms = schemaChecker('console-purchasing.openapi');

type Row = Record<string, unknown>;
type CreateOrderInput = Parameters<PurchaseOrderService['createOrder']>[2];

function caller(tenantId = TENANT_A, userId = OWNER_A, storeIds?: readonly string[]): PurchasingCaller {
  const context = {
    userId,
    tenantId,
    storeId: null,
    isPlatformAdmin: false,
    source: 'session',
    storeAccess: storeIds === undefined ? { kind: 'all' } : { kind: 'specific', storeIds },
  } as unknown as ResolvedContext;
  return { tenantId, userId, context: context as NonNullable<PurchasingCaller['context']>, requestId: null };
}
const callerB = (): PurchasingCaller => caller(TENANT_B, OWNER_B);
const inStores = (...storeIds: string[]): PurchasingCaller => caller(TENANT_A, OWNER_A, storeIds);

/** The role lookup answers `role` for every caller (memberships are not under test here). */
const roles = (role: string | null): MembershipRepository =>
  ({ findRoleCodeForUserInTenant: async () => role }) as unknown as MembershipRepository;
const orders = (role: string | null = 'owner'): PurchaseOrderService => new PurchaseOrderService(env!.app, roles(role));
const purchasing = (): PurchasingService => new PurchasingService(env!.app, roles('owner'));

interface Refusal {
  readonly status: number;
  readonly code: string | undefined;
  readonly details?: unknown;
}

async function refusal(work: Promise<unknown>): Promise<Refusal> {
  const err = await work.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(err instanceof HttpException)) throw new Error(`expected an HttpException, got ${String(err)}`);
  const body = err.getResponse() as { code?: string; details?: unknown };
  return { status: err.getStatus(), code: body.code, ...(body.details === undefined ? {} : { details: body.details }) };
}
const NOT_FOUND = 404;
const status = async (work: Promise<unknown>): Promise<number> => (await refusal(work)).status;

const count = async (sql: string, params: unknown[] = []): Promise<number> =>
  Number(Object.values((await admin.query<Record<string, string>>(sql, params)).rows[0]!)[0]);
const audits = (action: string): Promise<number> => count(`SELECT count(*) FROM audit_events WHERE action = $1 AND occurred_at >= $2`, [action, auditMark]);

async function newSupplier(who = caller()): Promise<string> {
  seq += 1;
  return (await purchasing().createSupplier(who, { name: `Order supplier ${seq}` }))['supplierId'] as string;
}

const line = (tenantProductRef = PRODUCT_A_ACTIVE, quantity = '10', patch: Row = {}): CreateOrderInput['lines'][number] => ({
  tenantProductRef,
  quantity,
  stockingUnit: 'each',
  unitCost: '2.5',
  ...patch,
});
const orderInput = (patch: Partial<CreateOrderInput> = {}): CreateOrderInput => ({
  supplierId: supplier,
  orderDate: TODAY,
  lines: [line()],
  ...patch,
});
const newOrder = (patch: Partial<CreateOrderInput> = {}, store = STORE_A_X): Promise<Row> => orders().createOrder(caller(), store, orderInput(patch));
const idOf = (order: Row): string => order['orderId'] as string;
const linesOf = (order: Row): Row[] => order['lines'] as Row[];
const lineRef = (order: Row, i = 0): string => linesOf(order)[i]!['lineRef'] as string;

type ReceiveLine = CreateReceiptInput['lines'][number];
const received = (order: Row, quantity: string, patch: Partial<ReceiveLine> = {}): ReceiveLine => ({
  ...line(PRODUCT_A_ACTIVE, quantity),
  orderLineRef: lineRef(order),
  ...patch,
});
const receiptInput = (order: Row, lines: readonly ReceiveLine[], patch: Partial<CreateReceiptInput> = {}): CreateReceiptInput => ({
  supplierId: supplier,
  businessDate: TODAY,
  purchaseOrderId: idOf(order),
  lines,
  ...patch,
});
const receive = (order: Row, lines: readonly ReceiveLine[], patch: Partial<CreateReceiptInput> = {}, store = STORE_A_X): Promise<Row> =>
  purchasing().createReceipt(caller(), store, receiptInput(order, lines, patch));
const read = (order: Row): Promise<Row> => orders().getOrder(caller(), idOf(order));
const quantities = (order: Row): unknown[] => linesOf(order).map((l) => [l['receivedQuantity'], l['onTheWayQuantity']]);

const listIds = async (patch: Partial<Parameters<PurchaseOrderService['listOrders']>[2]> = {}, store = STORE_A_X): Promise<unknown[]> => {
  const page = await orders().listOrders(caller(), store, { supplierId: null, view: null, pageToken: null, pageSize: null, ...patch });
  conforms('PurchaseOrderPage', page);
  return (page['items'] as Row[]).map(idOf);
};

const WRITTEN = `SELECT (SELECT count(*) FROM purchase_orders) + (SELECT count(*) FROM purchase_order_lines) + (SELECT count(*) FROM goods_receipts)
  + (SELECT count(*) FROM goods_receipt_lines) + (SELECT count(*) FROM stock_movements) + (SELECT count(*) FROM audit_events)
  + (SELECT count(*) FROM erpnext_posting_status) + (SELECT coalesce(sum(received_quantity), 0) FROM purchase_order_lines) AS n`;

/** The work is refused and leaves every table as it was. */
async function refusedUnwritten(work: () => Promise<unknown>): Promise<Refusal> {
  const before = await count(WRITTEN);
  const r = await refusal(work());
  expect(await count(WRITTEN)).toBe(before);
  return r;
}

beforeAll(async () => {
  env = await startPgEnvOrSkip('RTV-59 purchase orders');
  if (env === null) return;
  admin = new Pool({ connectionString: env.adminUri });
  await seedCatalogIsolationFixture(env);
  await admin.query(
    `INSERT INTO users (id, email, password_hash) VALUES ($1, 'rtv59-a@fixture.invalid', NULL), ($2, 'rtv59-b@fixture.invalid', NULL)`,
    [OWNER_A, OWNER_B],
  );
  await admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, tracking_mode, created_by, updated_by)
     VALUES ($1, $3, 'Third product', 'standard', 'none', $4, $4), ($2, $3, 'Batch product', 'standard', 'batch', $4, $4)`,
    [THIRD_PRODUCT, BATCH_PRODUCT, TENANT_A, OWNER_A],
  );
  await setNoWriteOffLimit(admin, TENANT_A, OWNER_A);
}, 240_000);

afterAll(async () => {
  if (admin) await admin.end();
  if (env) await stopPgEnv(env);
}, 60_000);

beforeEach(async () => {
  if (skipped()) return;
  await orders().setSetting(caller(), true);
  supplier = await newSupplier();
  auditMark = (await admin.query<{ now: Date }>(`SELECT clock_timestamp() AS now`)).rows[0]!.now;
});

afterEach(async () => {
  if (skipped()) return;
  await admin.query(`UPDATE stores SET deleted_at = NULL, is_active = true WHERE tenant_id = $1`, [TENANT_A]);
  await admin.query(`SET session_replication_role = replica; DELETE FROM supplier_return_request_lines; DELETE FROM supplier_return_requests; DELETE FROM write_off_request_lines; DELETE FROM write_off_requests; SET session_replication_role = DEFAULT`);
  await admin.query(`DELETE FROM supplier_return_lines`);
  await admin.query(`DELETE FROM supplier_returns`);
  await admin.query(`DELETE FROM goods_receipt_lines`);
  await admin.query(`DELETE FROM goods_receipts`);
  await admin.query(`DELETE FROM purchase_order_lines`);
  await admin.query(`DELETE FROM purchase_orders`);
  await admin.query(`DELETE FROM suppliers`);
  await admin.query(`DELETE FROM inventory_effect_integration WHERE effect_id IN (SELECT id FROM stock_movements WHERE event_type LIKE 'purchase_%')`);
  await admin.query(`DELETE FROM stock_movements WHERE event_type LIKE 'purchase_%'`);
  await admin.query(`DELETE FROM erpnext_posting_status WHERE kind = 'purchase_receipt'`);
  await admin.query(`DELETE FROM erpnext_item_map WHERE erpnext_item_ref LIKE 'RTV59-%'`);
  await admin.query(`DELETE FROM erpnext_warehouse_map WHERE erpnext_warehouse_ref LIKE 'RTV59-%'`);
  await admin.query(`DELETE FROM tenant_purchasing_settings`);
});

describe('RTV-59 the switch', () => {
  it('is off by default, and every order operation is then 404', async () => {
    if (skipped()) return;
    const order = await newOrder();
    await orders().cancelOrder(caller(), idOf(order));
    await orders().setSetting(caller(), false);
    expect(await status(newOrder())).toBe(NOT_FOUND);
    expect(await status(listIds())).toBe(NOT_FOUND);
    expect(await status(read(order))).toBe(NOT_FOUND);
    expect(await status(orders().cancelOrder(caller(), idOf(order)))).toBe(NOT_FOUND);
    expect(await status(orders().closeOrder(caller(), idOf(order)))).toBe(NOT_FOUND);
    expect(await orders().getSetting(callerB())).toEqual({ enabled: false, changedAt: null, changedBy: null });
  });

  it('is changed by an owner or tenant_admin with all-store access only; others read on or off', async () => {
    if (skipped()) return;
    for (const role of ['owner', 'tenant_admin']) {
      const setting = await orders(role).getSetting(caller());
      conforms('PurchaseOrdersSetting', setting);
      expect(setting).toEqual({ enabled: true, changedAt: expect.any(String), changedBy: OWNER_A });
      expect(await orders(role).getSetting(inStores(STORE_A_X))).toEqual({ enabled: true, changedAt: null, changedBy: null });
      expect(await status(orders(role).setSetting(inStores(STORE_A_X), false))).toBe(NOT_FOUND);
    }
    expect(await orders('store_manager').getSetting(inStores(STORE_A_X))).toEqual({ enabled: true, changedAt: null, changedBy: null });
    expect(await status(orders('store_manager').setSetting(caller(), false))).toBe(NOT_FOUND);
    expect(await status(orders(null).getSetting(caller()))).toBe(NOT_FOUND);
  });

  it('writes and audits a change once; the same value again writes nothing; posting is left alone', async () => {
    if (skipped()) return;
    const on = await orders().getSetting(caller());
    expect(await orders().setSetting(caller(), true)).toEqual(on);
    expect(await audits('purchasing.purchase_orders_setting.updated')).toBe(0);
    await admin.query(`UPDATE tenant_purchasing_settings SET posting_enabled = true, posting_changed_at = now(), posting_changed_by = $1`, [OWNER_A]);
    expect(await orders('tenant_admin').setSetting(caller(), false)).toMatchObject({ enabled: false });
    const audit = await admin.query(`SELECT metadata FROM audit_events WHERE action = 'purchasing.purchase_orders_setting.updated' AND occurred_at >= $1`, [auditMark]);
    expect(audit.rows).toEqual([{ metadata: expect.objectContaining({ old: true, new: false }) }]);
    expect(await count(`SELECT count(*) FROM tenant_purchasing_settings WHERE posting_enabled`)).toBe(1);
  });

  it('stays on while an order still expects goods, but not for a deleted store; off leaves receipts unchanged', async () => {
    if (skipped()) return;
    const order = await newOrder();
    const open = { status: 409, code: 'purchase_orders_open' };
    expect(await refusedUnwritten(() => orders().setSetting(caller(), false))).toEqual(open);
    const receipt = await receive(order, [received(order, '4')]);
    expect(await refusedUnwritten(() => orders().setSetting(caller(), false))).toEqual(open);
    await admin.query(`UPDATE stores SET is_active = false WHERE id = $1`, [STORE_A_X]);
    expect(await refusedUnwritten(() => orders().setSetting(caller(), false))).toEqual(open);
    await admin.query(`UPDATE stores SET is_active = true, deleted_at = now() WHERE id = $1`, [STORE_A_X]);
    expect(await orders().setSetting(caller(), false)).toMatchObject({ enabled: false });
    await admin.query(`UPDATE stores SET deleted_at = NULL WHERE id = $1`, [STORE_A_X]);
    expect(await purchasing().getReceipt(caller(), receipt['receiptId'] as string)).toEqual(receipt);
  });
});

describe('RTV-59 recording an order', () => {
  it('keeps what was ordered at the agreed cost, moves no stock and posts nothing', async () => {
    if (skipped()) return;
    const effects = `SELECT (SELECT count(*) FROM stock_movements) + (SELECT count(*) FROM erpnext_posting_status) AS n`;
    const before = await count(effects);
    const order = await newOrder({
      expectedDate: day(3),
      lines: [line(PRODUCT_A_ACTIVE, '3', { unitCost: '2.345' }), line(PRODUCT_A_RETIRED, '0.5', { stockingUnit: 'kg', unitCost: '10' })],
    });
    conforms('PurchaseOrder', order);
    expect(order).toMatchObject({
      storeId: STORE_A_X,
      supplierId: supplier,
      orderDate: TODAY,
      expectedDate: day(3),
      status: 'open',
      totalCost: '12.040000',
      endedAt: null,
      erpPosting: 'not_sent',
    });
    expect(linesOf(order)).toMatchObject([
      { quantity: '3.0000', unitCost: '2.345000', lineCost: '7.040000', receivedQuantity: '0.0000', onTheWayQuantity: '3.0000' },
      { quantity: '0.5000', stockingUnit: 'kg', lineCost: '5.000000', receivedQuantity: '0.0000', onTheWayQuantity: '0.5000' },
    ]);
    expect(await count(effects)).toBe(before);
    expect(await audits('purchasing.purchase_order.recorded')).toBe(1);
    expect(await orders('store_manager').getOrder(inStores(STORE_A_X), idOf(order))).toEqual(order);
  });

  it('refuses a wrong order and writes nothing', async () => {
    if (skipped()) return;
    const invalid = { status: 400, code: 'validation_error' };
    const bad = (patch: Partial<CreateOrderInput>): Promise<Refusal> => refusedUnwritten(() => newOrder(patch));
    expect(await bad({ lines: [line(), line(PRODUCT_A_ACTIVE.toUpperCase())] })).toEqual(invalid);
    expect(await bad({ lines: [line(PRODUCT_A_ACTIVE, '1.00001')] })).toEqual(invalid);
    expect(await bad({ orderDate: day(2) })).toEqual(invalid);
    expect(await bad({ expectedDate: day(-1) })).toEqual(invalid);
    expect((await bad({ supplierId: UNKNOWN })).status).toBe(NOT_FOUND);
    expect((await bad({ lines: [line(PRODUCT_B_ACTIVE)] })).status).toBe(NOT_FOUND);
    expect(await bad({ lines: [line(BATCH_PRODUCT)] })).toEqual(invalid);
    await purchasing().updateSupplier(caller(), supplier, { version: 1, active: false });
    expect(await bad({})).toEqual({ status: 422, code: 'supplier_inactive' });
  });

  it("takes any unit for a product without stock history at the store, afterwards only the product's own", async () => {
    if (skipped()) return;
    const boxes = [line(PRODUCT_A_ACTIVE, '1', { stockingUnit: 'box' })];
    const first = await newOrder({ lines: boxes });
    await receive(first, [received(first, '1', { stockingUnit: 'box' })]);
    expect(await refusedUnwritten(() => newOrder())).toEqual({ status: 400, code: 'validation_error' });
    await newOrder({ lines: boxes });
    await newOrder({}, STORE_A_Y);
  });
});

describe('RTV-59 listing orders', () => {
  it('is newest first, filtered by supplier and view, paged, and a token fits its filters only', async () => {
    if (skipped()) return;
    const other = await newSupplier();
    const o1 = await newOrder();
    const o2 = await newOrder({ supplierId: other });
    const o3 = await newOrder();
    await newOrder({}, STORE_A_Y);
    await orders().cancelOrder(caller(), idOf(o1));
    await receive(o3, [received(o3, '1')]);
    expect(await listIds()).toEqual([idOf(o3), idOf(o2), idOf(o1)]);
    expect(await listIds({ view: 'on_the_way' })).toEqual([idOf(o3), idOf(o2)]);
    expect(await listIds({ view: 'finished' })).toEqual([idOf(o1)]);
    expect(await listIds({ supplierId: other.toUpperCase() })).toEqual([idOf(o2)]);
    const filters = { supplierId: null, view: 'on_the_way' as const };
    const page = await orders().listOrders(caller(), STORE_A_X, { ...filters, pageToken: null, pageSize: 1 });
    const pageToken = page['nextPageToken'] as string;
    expect((page['items'] as Row[]).map(idOf)).toEqual([idOf(o3)]);
    expect(await listIds({ ...filters, pageToken })).toEqual([idOf(o2)]);
    for (const patch of [{ view: null }, { ...filters, supplierId: other }]) {
      expect(await status(listIds({ ...patch, pageToken }))).toBe(400);
    }
    expect(await status(listIds({ ...filters, pageToken }, STORE_A_Y))).toBe(400);
  });
});

describe('RTV-59 ending an order', () => {
  it('cancels an open order; nothing is on the way any more', async () => {
    if (skipped()) return;
    const order = await newOrder();
    const cancelled = await orders('store_manager').cancelOrder(inStores(STORE_A_X), idOf(order));
    conforms('PurchaseOrder', cancelled);
    expect(cancelled).toMatchObject({ status: 'cancelled', endedAt: expect.any(String) });
    expect(quantities(cancelled)).toEqual([['0.0000', '0.0000']]);
    expect(await audits('purchasing.purchase_order.cancelled')).toBe(1);
  });

  it('closes an open or partly received order and keeps what was received', async () => {
    if (skipped()) return;
    const untouched = await newOrder();
    expect(await orders().closeOrder(caller(), idOf(untouched))).toMatchObject({ status: 'closed' });
    const order = await newOrder();
    await receive(order, [received(order, '4')]);
    const closed = await orders().closeOrder(caller(), idOf(order));
    conforms('PurchaseOrder', closed);
    expect(closed).toMatchObject({ status: 'closed', endedAt: expect.any(String) });
    expect(quantities(closed)).toEqual([['4.0000', '0.0000']]);
    expect(await audits('purchasing.purchase_order.closed')).toBe(2);
  });

  it('refuses to cancel after a receipt, and to end an order that is received, closed or cancelled', async () => {
    if (skipped()) return;
    const notOpen = { status: 422, code: 'order_not_open' };
    const partly = await newOrder();
    await receive(partly, [received(partly, '4')]);
    expect(await refusedUnwritten(() => orders().cancelOrder(caller(), idOf(partly)))).toEqual({ status: 422, code: 'order_has_receipts' });
    await receive(partly, [received(partly, '6')]);
    const closed = await newOrder();
    await orders().closeOrder(caller(), idOf(closed));
    const cancelled = await newOrder();
    await orders().cancelOrder(caller(), idOf(cancelled));
    for (const order of [partly, closed, cancelled]) {
      expect(await refusedUnwritten(() => orders().cancelOrder(caller(), idOf(order)))).toEqual(notOpen);
      expect(await refusedUnwritten(() => orders().closeOrder(caller(), idOf(order)))).toEqual(notOpen);
    }
  });
});

describe('RTV-59 receiving against an order', () => {
  const invalid = { status: 400, code: 'validation_error' };

  it('counts receipts towards the order until everything arrived', async () => {
    if (skipped()) return;
    const order = await newOrder({ lines: [line(), line(PRODUCT_A_RETIRED, '2')] });
    const first = await receive(order, [received(order, '4', { unitCost: '9' }), line(THIRD_PRODUCT, '1')]);
    conforms('GoodsReceipt', first);
    expect(first).toMatchObject({ purchaseOrderId: idOf(order) });
    const [ordered, unordered] = linesOf(first) as [Row, Row];
    expect(ordered).toMatchObject({ orderLineRef: lineRef(order), orderCountedQuantity: '4.0000', unitCost: '9.000000' });
    expect(Object.keys(unordered)).not.toEqual(expect.arrayContaining(['orderLineRef']));
    expect(Object.keys(unordered)).not.toEqual(expect.arrayContaining(['orderCountedQuantity']));
    const partly = await read(order);
    conforms('PurchaseOrder', partly);
    expect(partly).toMatchObject({ status: 'partly_received', totalCost: order['totalCost'] });
    expect(quantities(partly)).toEqual([
      ['4.0000', '6.0000'],
      ['0.0000', '2.0000'],
    ]);
    await receive(order, [received(order, '6'), received(order, '2', { tenantProductRef: PRODUCT_A_RETIRED, orderLineRef: lineRef(order, 1).toUpperCase() })]);
    const done = await read(order);
    expect(done).toMatchObject({ status: 'received', endedAt: null });
    expect(quantities(done)).toEqual([
      ['10.0000', '0.0000'],
      ['2.0000', '0.0000'],
    ]);
  });

  it('a receipt without an order has no order fields', async () => {
    if (skipped()) return;
    const receipt = await purchasing().createReceipt(caller(), STORE_A_X, { supplierId: supplier, businessDate: TODAY, lines: [line()] });
    conforms('GoodsReceipt', receipt);
    expect(receipt).not.toHaveProperty('purchaseOrderId');
    expect(linesOf(receipt)[0]).not.toHaveProperty('orderLineRef');
    expect(linesOf(receipt)[0]).not.toHaveProperty('orderCountedQuantity');
  });

  it('refuses more than is left, naming every line, until the extra is accepted; the extra is stock but not counted', async () => {
    if (skipped()) return;
    const order = await newOrder({ lines: [line(), line(PRODUCT_A_RETIRED, '2')] });
    const second = (quantity: string, patch: Partial<ReceiveLine> = {}): ReceiveLine =>
      received(order, quantity, { tenantProductRef: PRODUCT_A_RETIRED, orderLineRef: lineRef(order, 1), ...patch });
    const over = await refusedUnwritten(() => receive(order, [received(order, '12.5', { acceptedExtraQuantity: '2' }), second('3')]));
    expect(over).toEqual({
      status: 422,
      code: 'receipt_exceeds_order',
      details: [
        { orderLineRef: lineRef(order), leftQuantity: '10.0000', extraQuantity: '2.5000' },
        { orderLineRef: lineRef(order, 1), leftQuantity: '2.0000', extraQuantity: '1.0000' },
      ],
    });
    for (const entry of over.details as Row[]) conforms('ReceiptOverOrderLine', entry);
    const receipt = await receive(order, [received(order, '12.5', { acceptedExtraQuantity: '2.5' }), second('1')]);
    expect(linesOf(receipt).map((l) => [l['quantity'], l['orderCountedQuantity']])).toEqual([
      ['12.5000', '10.0000'],
      ['1.0000', '1.0000'],
    ]);
    expect(quantities(await read(order))).toEqual([
      ['10.0000', '0.0000'],
      ['1.0000', '1.0000'],
    ]);
    // The first line is complete: more of it counts nothing.
    const more = await receive(order, [received(order, '1', { acceptedExtraQuantity: '1' })]);
    conforms('GoodsReceipt', more);
    expect(linesOf(more)[0]).toMatchObject({ quantity: '1.0000', orderCountedQuantity: '0.0000' });
    expect(await count(`SELECT sum(quantity) FROM stock_movements WHERE event_type = 'purchase_receipt' AND tenant_product_ref = $1`, [PRODUCT_A_ACTIVE])).toBe(13.5);
  });

  it('refuses a body that does not fit together (400), before anything about the order', async () => {
    if (skipped()) return;
    const order = await newOrder();
    await orders().closeOrder(caller(), idOf(order));
    const bad = (lines: readonly ReceiveLine[], patch: Partial<CreateReceiptInput> = {}): Promise<Refusal> =>
      refusedUnwritten(() => receive(order, lines, patch));
    expect(await bad([line()])).toEqual(invalid);
    expect(await bad([received(order, '1'), received(order, '1')])).toEqual(invalid);
    expect(await bad([received(order, '1'), received(order, '1', { tenantProductRef: PRODUCT_A_RETIRED })])).toEqual(invalid);
    expect(await bad([received(order, '1'), line()])).toEqual(invalid);
    expect(await bad([received(order, '1'), line(THIRD_PRODUCT, '1', { acceptedExtraQuantity: '1' })])).toEqual(invalid);
    expect(await bad([received(order, '1', { acceptedExtraQuantity: '0.00001' })])).toEqual(invalid);
    expect(await bad([received(order, '1')], { purchaseOrderId: undefined })).toEqual(invalid);
  });

  it('refuses in the documented order: switch, unknown order or line, not open, mismatch, line faults, quantities', async () => {
    if (skipped()) return;
    const order = await newOrder({ orderDate: TODAY, lines: [line(), line(PRODUCT_A_RETIRED, '2')] });
    const elsewhere = await newOrder({}, STORE_A_Y);
    const mismatch = { status: 422, code: 'order_mismatch' };
    const refused = (lines: readonly ReceiveLine[], patch: Partial<CreateReceiptInput> = {}): Promise<Refusal> =>
      refusedUnwritten(() => receive(order, lines, patch));

    // 3: the order, its store and its lines.
    expect((await refused([received(order, '99')], { purchaseOrderId: UNKNOWN })).status).toBe(NOT_FOUND);
    expect((await refused([received(elsewhere, '99')], { purchaseOrderId: idOf(elsewhere) })).status).toBe(NOT_FOUND);
    expect((await refused([received(elsewhere, '99')])).status).toBe(NOT_FOUND);

    // 5: supplier, product, unit and date; before the missing order line (6) and the quantity (7).
    const other = await newSupplier();
    expect(await refused([received(order, '99'), line(PRODUCT_A_RETIRED, '1')], { supplierId: other })).toEqual(mismatch);
    expect(await refused([received(order, '99', { tenantProductRef: PRODUCT_A_RETIRED })])).toEqual(mismatch);
    expect(await refused([received(order, '99', { stockingUnit: 'box' })])).toEqual(mismatch);
    expect(await refused([received(order, '99')], { businessDate: day(-1) })).toEqual(mismatch);

    // 6: an ordered product without its order line, and a unit other than the product's; before the quantity (7).
    expect(await refused([received(order, '99'), line(PRODUCT_A_RETIRED, '1')])).toEqual(invalid);
    await purchasing().createReceipt(caller(), STORE_A_X, { supplierId: supplier, businessDate: TODAY, lines: [line(THIRD_PRODUCT)] });
    expect(await refused([received(order, '99'), line(THIRD_PRODUCT, '1', { stockingUnit: 'box' })])).toEqual(invalid);
    expect(await refused([received(order, '99')])).toMatchObject({ status: 422, code: 'receipt_exceeds_order' });

    // 4: a finished order, before the mismatch (5).
    await orders().closeOrder(caller(), idOf(order));
    expect(await refused([received(order, '99')], { supplierId: other })).toEqual({ status: 422, code: 'order_not_open' });

    // 2: the switch, before the unknown order (3).
    await orders().cancelOrder(caller(), idOf(elsewhere));
    await orders().setSetting(caller(), false);
    expect(await refused([received(order, '99')], { purchaseOrderId: UNKNOWN })).toEqual({ status: 422, code: 'purchase_orders_off' });
  });

  it('with posting on, sends what arrived and nothing about the order', async () => {
    if (skipped()) return;
    await admin.query(`UPDATE tenant_purchasing_settings SET posting_enabled = true, posting_changed_at = now(), posting_changed_by = $1`, [OWNER_A]);
    await admin.query(
      `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
       VALUES (gen_random_uuid(), $1, $2, 'RTV59-ITEM', 'confirmed', 'manual', $3, now())`,
      [TENANT_A, PRODUCT_A_ACTIVE, OWNER_A],
    );
    await admin.query(
      `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref) VALUES (gen_random_uuid(), $1, $2, 'stock', 'RTV59-Stores')`,
      [TENANT_A, STORE_A_X],
    );
    const order = await newOrder();
    const receipt = await receive(order, [received(order, '12', { acceptedExtraQuantity: '2' })]);
    expect(linesOf(receipt)[0]).toMatchObject({ quantity: '12.0000', orderCountedQuantity: '10.0000' });
    const name = (await purchasing().getSupplier(caller(), supplier))['name'] as string;
    const recordedAt = await admin.query<{ at: string }>(
      `SELECT to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at FROM goods_receipts`,
    );
    const body = purchaseReceiptBody({
      receiptRef: receipt['receiptId'] as string,
      storeId: STORE_A_X,
      supplier: { supplierRef: supplier, name, taxRegistrationNumber: null },
      recordedAt: recordedAt.rows[0]!.at,
      supplierDeliveryNote: null,
      currencyCode: receipt['currencyCode'] as string,
      warehouseRef: { doctype: 'Warehouse', name: 'RTV59-Stores' },
      lines: [{ lineRef: lineRef(receipt), erpnextItemRef: { doctype: 'Item', name: 'RTV59-ITEM' }, quantity: '12.0000', unit: 'each', unitCost: '2.5000' }],
    });
    const intents = await admin.query(`SELECT payload_hash FROM erpnext_posting_status WHERE kind = 'purchase_receipt'`);
    expect(intents.rows).toEqual([{ payload_hash: purchasePayloadHash(body) }]);
  });

  it('a return leaves the order as it was', async () => {
    if (skipped()) return;
    const order = await newOrder();
    const receipt = await receive(order, [received(order, '10')]);
    const before = await read(order);
    const lines = [{ receiptLineRef: lineRef(receipt), quantity: '3' }];
    const receiptId = receipt['receiptId'] as string;
    const returns = olderReturnRoute(env!.app, roles('owner'));
    await returns.createReturn(caller(), STORE_A_X, { receiptId, businessDate: TODAY, reason: 'damaged', lines });
    expect(linesOf(await purchasing().getReceipt(caller(), receiptId))[0]).toMatchObject({ returnedQuantity: '3.0000' });
    expect(await read(order)).toEqual(before);
  });
});

describe('RTV-59 at once', () => {
  const settle = async (...work: Promise<unknown>[]): Promise<PromiseSettledResult<unknown>[]> => Promise.allSettled(work);
  const codes = (results: PromiseSettledResult<unknown>[]): unknown[] =>
    results.map((r) => (r.status === 'fulfilled' ? 'ok' : ((r.reason as HttpException).getResponse() as { code?: string }).code)).sort();

  it('two receipts of everything: one counts, the other is refused', async () => {
    if (skipped()) return;
    const order = await newOrder();
    const results = await settle(receive(order, [received(order, '10')]), receive(order, [received(order, '10')]));
    expect(codes(results)).toEqual(['ok', 'order_not_open']);
    expect(quantities(await read(order))).toEqual([['10.0000', '0.0000']]);
    expect(await count(`SELECT count(*) FROM goods_receipts`)).toBe(1);
  });

  it('two receipts of more than half: the second no longer fits', async () => {
    if (skipped()) return;
    const order = await newOrder();
    const results = await settle(receive(order, [received(order, '6')]), receive(order, [received(order, '6')]));
    expect(codes(results)).toEqual(['ok', 'receipt_exceeds_order']);
    expect(quantities(await read(order))).toEqual([['6.0000', '4.0000']]);
  });

  /** Hold a row, start the work one by one so that each waits behind the one before, then let go. */
  async function queued(hold: string, id: string, ...work: (() => Promise<unknown>)[]): Promise<PromiseSettledResult<unknown>[]> {
    const blocker = await admin.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(hold, [id]);
      const started: Promise<unknown>[] = [];
      for (const start of work) {
        const running = start();
        running.catch(() => undefined);
        started.push(running);
        for (let i = 0; (await count(`SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`)) < started.length; i += 1) {
          if (i === 200) throw new Error('the work did not wait for a lock');
          await new Promise((r) => setTimeout(r, 25));
        }
      }
      await blocker.query('COMMIT');
      return await Promise.allSettled(started);
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      blocker.release();
    }
  }
  const HOLD_ORDER = `SELECT 1 FROM purchase_orders WHERE id = $1 FOR UPDATE`;

  it('a close before a receipt refuses the receipt; a receipt before a close is counted', async () => {
    if (skipped()) return;
    const closedFirst = await newOrder();
    const close = (order: Row) => (): Promise<unknown> => orders().closeOrder(caller(), idOf(order));
    const receiveFour = (order: Row) => (): Promise<unknown> => receive(order, [received(order, '4')]);
    const refused = await queued(HOLD_ORDER, idOf(closedFirst), close(closedFirst), receiveFour(closedFirst));
    expect(refused.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(codes(refused)).toEqual(['ok', 'order_not_open']);
    expect(quantities(await read(closedFirst))).toEqual([['0.0000', '0.0000']]);

    const receivedFirst = await newOrder();
    expect(codes(await queued(HOLD_ORDER, idOf(receivedFirst), receiveFour(receivedFirst), close(receivedFirst)))).toEqual(['ok', 'ok']);
    const after = await read(receivedFirst);
    expect(after).toMatchObject({ status: 'closed' });
    expect(quantities(after)).toEqual([['4.0000', '0.0000']]);
  });

  it('switching off waits for an order being recorded, and then stays on', async () => {
    if (skipped()) return;
    // The new order stops at the supplier's row, after it took the shared settings lock.
    const results = await queued(
      `SELECT 1 FROM suppliers WHERE id = $1 FOR UPDATE`,
      supplier,
      () => newOrder(),
      () => orders().setSetting(caller(), false),
    );
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(codes(results)).toEqual(['ok', 'purchase_orders_open']);
  });
});

describe('RTV-59 who reaches an order', () => {
  it('another tenant, a store out of scope and a non-member get the 404', async () => {
    if (skipped()) return;
    await orders().setSetting(callerB(), true);
    const order = await newOrder();
    const out = inStores(STORE_A_Y);
    for (const [who, role] of [
      [callerB(), 'owner'],
      [out, 'store_manager'],
      [out, 'owner'],
      [caller(), null],
    ] as const) {
      const as = orders(role);
      expect(await status(as.getOrder(who, idOf(order)))).toBe(NOT_FOUND);
      expect(await status(as.cancelOrder(who, idOf(order)))).toBe(NOT_FOUND);
      expect(await status(as.closeOrder(who, idOf(order)))).toBe(NOT_FOUND);
      expect(await status(as.createOrder(who, STORE_A_X, orderInput()))).toBe(NOT_FOUND);
      expect(await status(as.listOrders(who, STORE_A_X, { supplierId: null, view: null, pageToken: null, pageSize: null }))).toBe(NOT_FOUND);
    }
    expect(await status(newOrder({}, STORE_B_X))).toBe(NOT_FOUND);
    expect(await status(orders().getOrder(caller(), UNKNOWN))).toBe(NOT_FOUND);
    expect(await read(order)).toEqual(order);
  });

  it('a suspended store works; of a deleted store an order can still be read and ended; an inactive supplier does not matter', async () => {
    if (skipped()) return;
    const kept = await newOrder();
    await admin.query(`UPDATE stores SET is_active = false WHERE id = $1`, [STORE_A_X]);
    const order = await newOrder();
    await receive(order, [received(order, '1')]);
    await purchasing().updateSupplier(caller(), supplier, { version: 1, active: false });
    await admin.query(`UPDATE stores SET is_active = true, deleted_at = now() WHERE id = $1`, [STORE_A_X]);
    expect(await status(newOrder())).toBe(NOT_FOUND);
    expect(await status(listIds())).toBe(NOT_FOUND);
    expect(await status(receive(order, [received(order, '1')]))).toBe(NOT_FOUND);
    expect(await read(order)).toMatchObject({ status: 'partly_received' });
    expect(await orders().closeOrder(caller(), idOf(order))).toMatchObject({ status: 'closed' });
    expect(await orders().cancelOrder(caller(), idOf(kept))).toMatchObject({ status: 'cancelled' });
  });
});
