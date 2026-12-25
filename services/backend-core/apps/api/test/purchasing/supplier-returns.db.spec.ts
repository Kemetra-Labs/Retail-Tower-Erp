/**
 * RT-1691 (W10 I-10b, third slice) — `SupplierReturnService` against real Postgres (Testcontainers, every migration, the
 * NOBYPASSRLS `app_test` pool, so the FORCE RLS policies decide). Seeds the T340 catalog isolation fixture.
 *
 * What this proves:
 *   - posting off: a return writes its lines at the receipt line's cost, one outbound `purchase_return` movement per line
 *     with a `not_posted` effect, raises the receipt line's returned quantity, carries the billing invoice, is audited;
 *   - nothing is written for a 4xx: more than what is left to return (422 `return_exceeds_received`), a line named twice
 *     (400), a line of another receipt (404), a receipt of another store (404), an inactive supplier (422);
 *   - posting on: a pending receipt is 422 `receipt_not_posted`; once posted, the `purchase_return` intent
 *     (`supplier_return:<id>`) carries the hash of the body rebuilt from the frozen rows and the effects are linked;
 *   - the store's list pages newest first.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import 'reflect-metadata';

import { HttpException } from '@nestjs/common';
import { Pool } from 'pg';

import type { MembershipRepository, ResolvedContext } from '../../src/context';
import {
  goodsReceiptExternalId,
  purchasePayloadHash,
  purchaseReturnBody,
  supplierReturnExternalId,
} from '../../src/purchasing/purchasing.posting';
import { PurchasingService, type PurchasingCaller } from '../../src/purchasing/purchasing.service';
import { SupplierInvoiceService, type CreateInvoiceInput } from '../../src/purchasing/supplier-invoices.service';
import { SupplierReturnService, type CreateReturnInput } from '../../src/purchasing/supplier-returns.service';
import { olderReturnRoute, setNoWriteOffLimit } from './__older-return-route';
import { startPgEnvOrSkip } from '../_helpers/device-module-app';
import { stopPgEnv, type PgTestEnv } from '../_helpers/postgres-container';
import { PRODUCT_A_ACTIVE, STORE_A_X, STORE_A_Y, TENANT_A, TENANT_B, seedCatalogIsolationFixture } from '../catalog/__support__/isolation-harness';

const OWNER_A = '0a000000-0000-7000-8000-000000169121';
const OWNER_B = '0b000000-0000-7000-8000-000000169122';
const TODAY = new Date().toISOString().slice(0, 10);

let env: PgTestEnv | null = null;
let admin: Pool;
let seq = 0;

const skipped = (): boolean => env === null;

function caller(tenantId: string, userId: string, patch: Partial<ResolvedContext> = {}): PurchasingCaller {
  const context = { userId, tenantId, storeId: null, isPlatformAdmin: false, source: 'session', storeAccess: { kind: 'all' }, ...patch };
  return { tenantId, userId, context: context as NonNullable<PurchasingCaller['context']>, requestId: null };
}
const callerA = (): PurchasingCaller => caller(TENANT_A, OWNER_A);
const callerB = (): PurchasingCaller => caller(TENANT_B, OWNER_B);

const memberships = { findRoleCodeForUserInTenant: async () => 'owner' } as unknown as MembershipRepository;
const purchasing = (): PurchasingService => new PurchasingService(env!.app, memberships);
const invoices = (): SupplierInvoiceService => new SupplierInvoiceService(env!.app, memberships);
const returns = () => olderReturnRoute(env!.app, memberships);

async function errorOf(work: Promise<unknown>): Promise<{ status: number; code: string | undefined }> {
  const err = await work.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(err instanceof HttpException)) throw new Error(`expected an HttpException, got ${String(err)}`);
  const body = err.getResponse() as { code?: string };
  return { status: err.getStatus(), code: typeof body === 'object' ? body.code : undefined };
}

const n = async (sql: string, params: unknown[] = []): Promise<number> =>
  Number(Object.values((await admin.query<Record<string, string>>(sql, params)).rows[0]!)[0]);

async function newSupplier(who = callerA()): Promise<string> {
  seq += 1;
  const s = await purchasing().createSupplier(who, { name: `Supplier D${seq}`, taxRegistrationNumber: '987654321' });
  return s['supplierId'] as string;
}

/** A goods receipt of 2 x 5.25 (line cost 10.50). */
async function newReceipt(supplierId: string): Promise<string> {
  const r = await purchasing().createReceipt(callerA(), STORE_A_X, {
    supplierId,
    businessDate: TODAY,
    lines: [{ tenantProductRef: PRODUCT_A_ACTIVE, quantity: '2', stockingUnit: 'each', unitCost: '5.25' }],
  });
  return r['receiptId'] as string;
}

function receiptsInvoice(supplierId: string, receiptIds: string[], patch: Partial<CreateInvoiceInput> = {}): CreateInvoiceInput {
  seq += 1;
  return {
    basis: 'receipts',
    supplierId,
    supplierInvoiceNumber: `INV-${seq}`,
    invoiceDate: TODAY,
    dueDate: TODAY,
    vatApplies: false,
    supplierTotal: (10.5 * receiptIds.length).toFixed(2),
    receiptIds,
    ...patch,
  } as CreateInvoiceInput;
}

async function setPosting(on: boolean): Promise<void> {
  await admin.query(
    `INSERT INTO tenant_purchasing_settings (tenant_id, posting_enabled, posting_changed_at, posting_changed_by)
     VALUES ($1, $2, now(), $3)
     ON CONFLICT (tenant_id) DO UPDATE SET posting_enabled = $2, posting_changed_at = now(), posting_changed_by = $3`,
    [TENANT_A, on, OWNER_A],
  );
}

async function mapErp(): Promise<void> {
  await admin.query(
    `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
     VALUES (gen_random_uuid(), $1, $2, 'RT1691R-ITEM-A', 'confirmed', 'manual', $3, now())`,
    [TENANT_A, PRODUCT_A_ACTIVE, OWNER_A],
  );
  await admin.query(
    `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref)
     VALUES (gen_random_uuid(), $1, $2, 'stock', 'RT1691R-Stores X - T')`,
    [TENANT_A, STORE_A_X],
  );
}

/** Mark the posting intent of `externalId` posted in ERPNext. */
async function markPosted(externalId: string): Promise<void> {
  await admin.query(`UPDATE erpnext_posting_status SET status = 'posted', document_ref = 'DOC-1' WHERE external_id = $1`, [externalId]);
}

const DOC_COUNTS = `SELECT (SELECT count(*) FROM supplier_returns) + (SELECT count(*) FROM supplier_return_lines)
  + (SELECT count(*) FROM stock_movements WHERE event_type = 'purchase_return')
  + (SELECT count(*) FROM erpnext_posting_status WHERE kind = 'purchase_return')
  + (SELECT coalesce(sum(returned_quantity), 0) FROM goods_receipt_lines) AS n`;

beforeAll(async () => {
  env = await startPgEnvOrSkip('RT-1691 supplier returns');
  if (env === null) return;
  admin = new Pool({ connectionString: env.adminUri });
  await seedCatalogIsolationFixture(env);
  await admin.query(
    `INSERT INTO users (id, email, password_hash) VALUES ($1, 'rt1691r-a@fixture.invalid', NULL), ($2, 'rt1691r-b@fixture.invalid', NULL)
     ON CONFLICT DO NOTHING`,
    [OWNER_A, OWNER_B],
  );
  await setNoWriteOffLimit(admin, TENANT_A, OWNER_A);
}, 240_000);

afterAll(async () => {
  if (admin) await admin.end();
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  if (skipped()) return;
  for (const sql of [
    // RTV-46: the request behind a return is append-only.
    `SET session_replication_role = replica; DELETE FROM supplier_return_request_lines; DELETE FROM supplier_return_requests; DELETE FROM write_off_request_lines; DELETE FROM write_off_requests; SET session_replication_role = DEFAULT`,
    `DELETE FROM supplier_return_lines`,
    `DELETE FROM supplier_returns`,
    `DELETE FROM supplier_invoice_lines`,
    `UPDATE goods_receipts SET invoice_id = NULL`,
    `DELETE FROM supplier_invoices`,
    `DELETE FROM goods_receipt_lines`,
    `DELETE FROM goods_receipts`,
    `DELETE FROM suppliers`,
    `DELETE FROM inventory_effect_integration WHERE effect_id IN (SELECT id FROM stock_movements WHERE event_type IN ('purchase_receipt', 'purchase_return'))`,
    `DELETE FROM stock_movements WHERE event_type IN ('purchase_receipt', 'purchase_return')`,
    `DELETE FROM erpnext_posting_status WHERE kind IN ('purchase_receipt', 'purchase_invoice', 'purchase_return')`,
    `DELETE FROM erpnext_item_map WHERE erpnext_item_ref LIKE 'RT1691R-%'`,
    `DELETE FROM erpnext_warehouse_map WHERE erpnext_warehouse_ref LIKE 'RT1691R-%'`,
    `DELETE FROM tenant_purchasing_settings`,
  ]) {
    await admin.query(sql);
  }
});

function ret(receiptId: string, lines: { receiptLineRef: string; quantity: string }[]): CreateReturnInput {
  return { receiptId, businessDate: TODAY, reason: 'damaged', note: 'Broken seals', lines };
}

async function receiptLine(receiptId: string): Promise<string> {
  const r = await purchasing().getReceipt(callerA(), receiptId);
  return (r['lines'] as Record<string, unknown>[])[0]!['lineRef'] as string;
}

describe('RT-1691 supplier returns — posting off', () => {
  it('returns goods at the receipt cost, moves stock out and raises the returned quantity', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    const receiptId = await newReceipt(supplierId);
    const lineRef = await receiptLine(receiptId);
    const inv = await invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [receiptId]));
    const body = await returns().createReturn(callerA(), STORE_A_X, ret(receiptId, [{ receiptLineRef: lineRef, quantity: '0.5' }]));
    expect(body).toMatchObject({
      storeId: STORE_A_X,
      receiptId,
      invoiceId: inv['invoiceId'],
      supplierId,
      reason: 'damaged',
      note: 'Broken seals',
      totalCost: '2.630000',
      posting: { status: 'not_enabled' },
    });
    expect((body['lines'] as Record<string, unknown>[]).map((l) => [l['receiptLineRef'], l['quantity'], l['unitCost'], l['lineCost']])).toEqual([
      [lineRef, '0.5000', '5.250000', '2.630000'],
    ]);
    const moves = await admin.query<{ movement_type: string; quantity: string; state: string }>(
      `SELECT sm.movement_type, sm.quantity::text AS quantity, iei.state
         FROM stock_movements sm JOIN inventory_effect_integration iei ON iei.effect_id = sm.id
        WHERE sm.event_type = 'purchase_return' AND sm.event_ref_id = $1`,
      [body['returnId']],
    );
    expect(moves.rows).toEqual([{ movement_type: 'outbound', quantity: '-0.5000', state: 'not_posted' }]);
    const receipt = await purchasing().getReceipt(callerA(), receiptId);
    expect((receipt['lines'] as Record<string, unknown>[])[0]!['returnedQuantity']).toBe('0.5000');
    expect(await n(`SELECT count(*) FROM audit_events WHERE action = 'purchasing.supplier_return.recorded' AND target_id = $1`, [body['returnId']])).toBe(1);
  });

  it('writes nothing for a 4xx (too much, twice, another receipt, another store, an inactive supplier)', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    const receiptId = await newReceipt(supplierId);
    const other = await newReceipt(supplierId);
    const lineRef = await receiptLine(receiptId);
    const otherLine = await receiptLine(other);
    await returns().createReturn(callerA(), STORE_A_X, ret(receiptId, [{ receiptLineRef: lineRef, quantity: '1.5' }]));
    const before = await n(DOC_COUNTS);
    const cases: [string, CreateReturnInput, number, string | undefined][] = [
      [STORE_A_X, ret(receiptId, [{ receiptLineRef: lineRef, quantity: '0.5001' }]), 422, 'return_exceeds_received'],
      [STORE_A_X, ret(receiptId, [{ receiptLineRef: lineRef, quantity: '0.1' }, { receiptLineRef: lineRef, quantity: '0.1' }]), 400, 'validation_error'],
      [STORE_A_X, ret(receiptId, [{ receiptLineRef: otherLine, quantity: '0.1' }]), 404, undefined],
      [STORE_A_Y, ret(receiptId, [{ receiptLineRef: lineRef, quantity: '0.1' }]), 404, undefined],
    ];
    for (const [store, input, status, code] of cases) {
      expect(await errorOf(returns().createReturn(callerA(), store, input))).toEqual({ status, code });
    }
    await admin.query(`UPDATE suppliers SET active = false WHERE id = $1`, [supplierId]);
    expect(await errorOf(returns().createReturn(callerA(), STORE_A_X, ret(receiptId, [{ receiptLineRef: lineRef, quantity: '0.1' }])))).toEqual({
      status: 422,
      code: 'supplier_inactive',
    });
    await admin.query(`UPDATE suppliers SET active = true WHERE id = $1`, [supplierId]);
    expect(await n(DOC_COUNTS)).toBe(before);
    await returns().createReturn(callerA(), STORE_A_X, ret(receiptId, [{ receiptLineRef: lineRef, quantity: '0.5' }]));
  });

  it("lists a store's returns newest first, paged", async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    const receiptId = await newReceipt(supplierId);
    const lineRef = await receiptLine(receiptId);
    const a = await returns().createReturn(callerA(), STORE_A_X, ret(receiptId, [{ receiptLineRef: lineRef, quantity: '0.5' }]));
    const b = await returns().createReturn(callerA(), STORE_A_X, ret(receiptId, [{ receiptLineRef: lineRef, quantity: '0.5' }]));
    const page1 = await returns().listReturns(callerA(), STORE_A_X, { pageToken: null, pageSize: 1 });
    expect((page1['items'] as Record<string, unknown>[]).map((r) => r['returnId'])).toEqual([b['returnId']]);
    const page2 = await returns().listReturns(callerA(), STORE_A_X, { pageToken: page1['nextPageToken'] as string, pageSize: 1 });
    expect((page2['items'] as Record<string, unknown>[]).map((r) => r['returnId'])).toEqual([a['returnId']]);
    expect(await errorOf(returns().listReturns(callerA(), STORE_A_Y, { pageToken: page1['nextPageToken'] as string, pageSize: 1 }))).toEqual({
      status: 400,
      code: 'validation_error',
    });
    expect(await errorOf(returns().listReturns(callerB(), STORE_A_X, { pageToken: null, pageSize: null }))).toEqual({ status: 404, code: undefined });
  });
});

describe('RT-1691 supplier returns — posting on', () => {
  it('returns only a posted receipt and writes the purchase_return intent over the frozen body', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    await setPosting(true);
    await mapErp();
    const receiptId = await newReceipt(supplierId);
    const lineRef = await receiptLine(receiptId);
    expect(await errorOf(returns().createReturn(callerA(), STORE_A_X, ret(receiptId, [{ receiptLineRef: lineRef, quantity: '1' }])))).toEqual({
      status: 422,
      code: 'receipt_not_posted',
    });
    await markPosted(goodsReceiptExternalId(receiptId));
    const body = await returns().createReturn(callerA(), STORE_A_X, ret(receiptId, [{ receiptLineRef: lineRef, quantity: '1' }]));
    const returnId = body['returnId'] as string;
    expect(body['posting']).toMatchObject({ status: 'pending' });
    const intent = (
      await admin.query<{ id: string; payload_hash: string; store_id: string }>(
        `SELECT id::text AS id, payload_hash, store_id::text AS store_id FROM erpnext_posting_status WHERE external_id = $1 AND kind = 'purchase_return'`,
        [supplierReturnExternalId(returnId)],
      )
    ).rows[0]!;
    expect(intent.store_id).toBe(STORE_A_X);
    const line = (
      await admin.query(`SELECT id::text AS id, erpnext_item_ref FROM supplier_return_lines WHERE return_id = $1`, [returnId])
    ).rows[0];
    const rebuilt = purchaseReturnBody({
      returnRef: returnId,
      storeId: STORE_A_X,
      supplier: { supplierRef: supplierId, name: body['supplierName'] as string, taxRegistrationNumber: '987654321' },
      recordedAt: body['recordedAt'] as string,
      reason: 'damaged',
      receiptExternalId: goodsReceiptExternalId(receiptId),
      invoiceExternalId: null,
      warehouseRef: { doctype: 'Warehouse', name: 'RT1691R-Stores X - T' },
      lines: [{ lineRef: line.id, receiptLineRef: lineRef, erpnextItemRef: { doctype: 'Item', name: 'RT1691R-ITEM-A' }, quantity: '1.0000', unit: 'each' }],
    });
    expect(line.erpnext_item_ref).toBe('RT1691R-ITEM-A');
    expect(intent.payload_hash).toBe(purchasePayloadHash(rebuilt));
    const effects = await admin.query<{ state: string; posting_status_id: string }>(
      `SELECT iei.state, iei.posting_status_id::text AS posting_status_id
         FROM inventory_effect_integration iei JOIN stock_movements sm ON sm.id = iei.effect_id
        WHERE sm.event_type = 'purchase_return' AND sm.event_ref_id = $1`,
      [returnId],
    );
    expect(effects.rows).toEqual([{ state: 'pending', posting_status_id: intent.id }]);
  });
});
