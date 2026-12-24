/**
 * RT-1691 (W10 I-10b) — `PurchasingService` against real Postgres (Testcontainers, every migration including 0154 and
 * 0155, the NOBYPASSRLS `app_test` pool, so the FORCE RLS policies decide). Seeds the T340 catalog isolation fixture
 * (two tenants x two stores, an active and a retired product each).
 *
 * What this proves:
 *   - suppliers: create, read, list (sorted, paged, inactive only on request), edit with the optimistic version; one
 *     active supplier per name (409 `supplier_name_taken`, also on reactivation), 409 `version_conflict`; audited;
 *   - goods receipt, posting off: the receipt, its lines, one inbound `purchase_receipt` movement per line at the
 *     store's primary location with a `not_posted` integration record, the audit row, `posting: not_enabled`, no posting
 *     intent; line cost rounded half up to two decimals and the total;
 *   - nothing is written for a 4xx: a unit other than the established one (400), more than four quantity decimals
 *     (400), a future business date (400), an inactive supplier (422), another tenant's product (404);
 *   - store scope: a store_manager reaches only its stores, a non-member nothing (404);
 *   - goods receipt, posting on: 422 `item_not_mapped` writes nothing; with the references mapped, ONE transaction
 *     writes the `purchase_receipt` intent (`goods_receipt:<id>`, pending) whose hash is the canonical hash of the body
 *     rebuilt from the frozen rows, the frozen item and warehouse references, and the effects linked `pending`;
 *   - tenant isolation: another tenant's receipt and supplier are 404.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import 'reflect-metadata';

import { HttpException } from '@nestjs/common';
import { Pool } from 'pg';

import type { MembershipRepository, ResolvedContext } from '../../src/context';
import { atScale } from '../../src/purchasing/purchasing.money';
import { purchasePayloadHash, purchaseReceiptBody } from '../../src/purchasing/purchasing.posting';
import {
  PurchasingService,
  type CreateReceiptInput,
  type PurchasingCaller,
} from '../../src/purchasing/purchasing.service';
import { startPgEnvOrSkip } from '../_helpers/device-module-app';
import { stopPgEnv, type PgTestEnv } from '../_helpers/postgres-container';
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

const OWNER_A = '0a000000-0000-7000-8000-000000169101';
const OWNER_B = '0b000000-0000-7000-8000-000000169102';
const TODAY = new Date().toISOString().slice(0, 10);

let env: PgTestEnv | null = null;
let admin: Pool;
let seq = 0;

const skipped = (): boolean => env === null;

function ctx(userId: string, tenantId: string, patch: Partial<ResolvedContext> = {}): NonNullable<PurchasingCaller['context']> {
  return {
    userId,
    tenantId,
    storeId: null,
    isPlatformAdmin: false,
    source: 'session',
    storeAccess: { kind: 'all' },
    ...patch,
  } as NonNullable<PurchasingCaller['context']>;
}

const callerA = (patch: Partial<ResolvedContext> = {}): PurchasingCaller => ({
  tenantId: TENANT_A,
  userId: OWNER_A,
  context: ctx(OWNER_A, TENANT_A, patch),
  requestId: null,
});
const callerB = (): PurchasingCaller => ({ tenantId: TENANT_B, userId: OWNER_B, context: ctx(OWNER_B, TENANT_B), requestId: null });

/** A service whose role lookup answers `role` for every caller (memberships are not under test here). */
function service(role: string | null = 'owner'): PurchasingService {
  const memberships = { findRoleCodeForUserInTenant: async () => role } as unknown as MembershipRepository;
  return new PurchasingService(env!.app, memberships);
}

async function errorOf(work: Promise<unknown>): Promise<{ status: number; code: string | undefined }> {
  const err = await work.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(err instanceof HttpException)) throw new Error(`expected an HttpException, got ${String(err)}`);
  const body = err.getResponse() as { code?: string };
  return { status: err.getStatus(), code: typeof body === 'object' ? body.code : undefined };
}

/** The single value of a one-row, one-column count query. */
const n = async (sql: string, params: unknown[] = []): Promise<number> =>
  Number(Object.values((await admin.query<Record<string, string>>(sql, params)).rows[0]!)[0]);

async function newSupplier(name?: string, caller = callerA()): Promise<string> {
  seq += 1;
  const s = await service().createSupplier(caller, { name: name ?? `Supplier ${seq}`, taxRegistrationNumber: '123456789' });
  return s['supplierId'] as string;
}

function receipt(supplierId: string, patch: Partial<CreateReceiptInput> = {}): CreateReceiptInput {
  return {
    supplierId,
    businessDate: TODAY,
    supplierDeliveryNote: 'DN-1',
    lines: [{ tenantProductRef: PRODUCT_A_ACTIVE, quantity: '3', stockingUnit: 'each', unitCost: '2.345' }],
    ...patch,
  };
}

async function setPosting(tenant: string, on: boolean, actor: string): Promise<void> {
  await admin.query(
    `INSERT INTO tenant_purchasing_settings (tenant_id, posting_enabled, posting_changed_at, posting_changed_by)
     VALUES ($1, $2, now(), $3)
     ON CONFLICT (tenant_id) DO UPDATE SET posting_enabled = $2, posting_changed_at = now(), posting_changed_by = $3`,
    [tenant, on, actor],
  );
}

const DOC_COUNTS = `SELECT (SELECT count(*) FROM goods_receipts) + (SELECT count(*) FROM goods_receipt_lines)
  + (SELECT count(*) FROM stock_movements WHERE event_type = 'purchase_receipt')
  + (SELECT count(*) FROM erpnext_posting_status WHERE kind = 'purchase_receipt') AS n`;

beforeAll(async () => {
  env = await startPgEnvOrSkip('RT-1691 purchasing');
  if (env === null) return;
  admin = new Pool({ connectionString: env.adminUri });
  await seedCatalogIsolationFixture(env);
  await admin.query(
    `INSERT INTO users (id, email, password_hash) VALUES ($1, 'rt1691-a@fixture.invalid', NULL), ($2, 'rt1691-b@fixture.invalid', NULL)
     ON CONFLICT DO NOTHING`,
    [OWNER_A, OWNER_B],
  );
}, 240_000);

afterAll(async () => {
  if (admin) await admin.end();
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  if (skipped()) return;
  await admin.query(`DELETE FROM goods_receipt_lines`);
  await admin.query(`DELETE FROM goods_receipts`);
  await admin.query(`DELETE FROM suppliers`);
  await admin.query(`DELETE FROM inventory_effect_integration WHERE effect_id IN (SELECT id FROM stock_movements WHERE event_type = 'purchase_receipt')`);
  await admin.query(`DELETE FROM stock_movements WHERE event_type = 'purchase_receipt' OR reason = 'rt1691-establish'`);
  await admin.query(`DELETE FROM erpnext_posting_status WHERE kind = 'purchase_receipt'`);
  await admin.query(`DELETE FROM erpnext_item_map WHERE erpnext_item_ref LIKE 'RT1691-%'`);
  await admin.query(`DELETE FROM erpnext_warehouse_map WHERE erpnext_warehouse_ref LIKE 'RT1691-%'`);
  await admin.query(`DELETE FROM tenant_purchasing_settings`);
});

describe('RT-1691 suppliers', () => {
  it('creates, reads and audits a supplier; erpMirror follows the posting switch', async () => {
    if (skipped()) return;
    const created = await service().createSupplier(callerA(), { name: '  Nile Foods ', phone: '+20 100 000 0000' });
    expect(created).toMatchObject({ name: 'Nile Foods', active: true, version: 1, erpMirror: 'not_enabled', taxRegistrationNumber: null });
    const id = created['supplierId'] as string;
    expect(await n(`SELECT count(*) FROM audit_events WHERE action = 'purchasing.supplier.created' AND target_id = $1`, [id])).toBe(1);
    await setPosting(TENANT_A, true, OWNER_A);
    expect(await service('store_manager').getSupplier(callerA(), id)).toMatchObject({ supplierId: id, erpMirror: 'pending' });
  });

  it('keeps one active supplier per name (case-insensitive), also on reactivation', async () => {
    if (skipped()) return;
    const id = await newSupplier('Delta Trading');
    expect(await errorOf(service().createSupplier(callerA(), { name: 'delta trading' }))).toEqual({ status: 409, code: 'supplier_name_taken' });
    const off = await service().updateSupplier(callerA(), id, { version: 1, active: false });
    expect(off).toMatchObject({ active: false, version: 2 });
    const second = await newSupplier('DELTA TRADING');
    expect(second).not.toBe(id);
    expect(await errorOf(service().updateSupplier(callerA(), id, { version: 2, active: true }))).toEqual({
      status: 409,
      code: 'supplier_name_taken',
    });
    await newSupplier('Delta Trading', callerB());
  });

  it('refuses a stale version (409 version_conflict) and audits an edit', async () => {
    if (skipped()) return;
    const id = await newSupplier();
    await service().updateSupplier(callerA(), id, { version: 1, note: 'Pays monthly', defaultPaymentTermsDays: 30 });
    expect(await errorOf(service().updateSupplier(callerA(), id, { version: 1, phone: null }))).toEqual({
      status: 409,
      code: 'version_conflict',
    });
    const r = await service().getSupplier(callerA(), id);
    expect(r).toMatchObject({ version: 2, note: 'Pays monthly', defaultPaymentTermsDays: 30 });
    expect(await n(`SELECT count(*) FROM audit_events WHERE action = 'purchasing.supplier.updated' AND target_id = $1`, [id])).toBe(1);
  });

  it('lists by name, pages, shows inactive only on request, and refuses a foreign page token', async () => {
    if (skipped()) return;
    await newSupplier('Charlie');
    const alpha = await newSupplier('alpha');
    await newSupplier('Bravo');
    await service().updateSupplier(callerA(), alpha, { version: 1, active: false });
    const first = await service().listSuppliers(callerA(), { includeInactive: false, pageToken: null, pageSize: 1 });
    expect((first['items'] as { name: string }[]).map((s) => s.name)).toEqual(['Bravo']);
    const token = first['nextPageToken'] as string;
    const second = await service().listSuppliers(callerA(), { includeInactive: false, pageToken: token, pageSize: 10 });
    expect((second['items'] as { name: string }[]).map((s) => s.name)).toEqual(['Charlie']);
    expect(second['nextPageToken']).toBeUndefined();
    const all = await service().listSuppliers(callerA(), { includeInactive: true, pageToken: null, pageSize: null });
    expect((all['items'] as { name: string }[]).map((s) => s.name)).toEqual(['alpha', 'Bravo', 'Charlie']);
    expect((await errorOf(service().listSuppliers(callerA(), { includeInactive: true, pageToken: token, pageSize: 1 }))).status).toBe(400);
    expect((await service().listSuppliers(callerB(), { includeInactive: true, pageToken: null, pageSize: null }))['items']).toEqual([]);
  });

  it("another tenant's supplier is the non-disclosing 404", async () => {
    if (skipped()) return;
    const id = await newSupplier();
    expect((await errorOf(service().getSupplier(callerB(), id))).status).toBe(404);
    expect((await errorOf(service().updateSupplier(callerB(), id, { version: 1, note: 'x' }))).status).toBe(404);
  });
});

describe('RT-1691 goods receipts — posting off', () => {
  it('records the receipt, its inbound movements, not_posted effects and the audit in one transaction', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    const body = await service().createReceipt(
      callerA(),
      STORE_A_X,
      receipt(supplierId, {
        lines: [
          { tenantProductRef: PRODUCT_A_ACTIVE, quantity: '3', stockingUnit: 'each', unitCost: '2.345' },
          { tenantProductRef: PRODUCT_A_RETIRED, quantity: '0.5', stockingUnit: 'kg', unitCost: '10' },
        ],
      }),
    );
    expect(body).toMatchObject({
      storeId: STORE_A_X,
      supplierId,
      businessDate: TODAY,
      supplierDeliveryNote: 'DN-1',
      currencyCode: expect.stringMatching(/^[A-Z]{3}$/),
      totalCost: '12.040000',
      billing: 'unbilled',
      invoiceId: null,
      posting: { status: 'not_enabled' },
    });
    const lines = body['lines'] as Record<string, unknown>[];
    expect(lines.map((l) => [l['quantity'], l['unitCost'], l['lineCost'], l['returnedQuantity']])).toEqual([
      ['3.0000', '2.345000', '7.040000', '0.0000'],
      ['0.5000', '10.000000', '5.000000', '0.0000'],
    ]);
    const receiptId = body['receiptId'] as string;
    const moves = await admin.query<{ movement_type: string; quantity: string; event_ref_id: string; state: string; kind: string }>(
      `SELECT sm.movement_type, sm.quantity::text AS quantity, sm.event_ref_id::text AS event_ref_id, iei.state, sl.kind
         FROM stock_movements sm
         JOIN inventory_effect_integration iei ON iei.effect_id = sm.id
         JOIN stock_locations sl ON sl.id = sm.stock_location_id
        WHERE sm.event_type = 'purchase_receipt' ORDER BY sm.quantity DESC`,
    );
    expect(moves.rows).toEqual([
      { movement_type: 'inbound', quantity: '3.0000', event_ref_id: receiptId, state: 'not_posted', kind: 'primary' },
      { movement_type: 'inbound', quantity: '0.5000', event_ref_id: receiptId, state: 'not_posted', kind: 'primary' },
    ]);
    expect(await n(`SELECT count(*) FROM erpnext_posting_status WHERE kind = 'purchase_receipt'`)).toBe(0);
    expect(await n(`SELECT count(*) FROM audit_events WHERE action = 'purchasing.goods_receipt.recorded' AND target_id = $1`, [receiptId])).toBe(1);
    expect(await service('store_manager').getReceipt(callerA({ storeAccess: { kind: 'specific', storeIds: [STORE_A_X] } }), receiptId)).toEqual(body);
  });

  it('writes nothing for a 4xx (unit, decimals, future date, inactive supplier, foreign product)', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    const location = (await admin.query(`SELECT id FROM stock_locations WHERE store_id = $1 AND kind = 'primary'`, [STORE_A_X])).rows[0].id;
    await admin.query(
      `INSERT INTO stock_movements (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, reason,
                                    occurred_at, created_by, stock_location_id, inventory_status)
       VALUES (gen_random_uuid(), $1, $2, 'inbound', 1, 'each', $3, 'rt1691-establish', now(), $4, $5, 'sellable')`,
      [TENANT_A, STORE_A_X, PRODUCT_A_ACTIVE, OWNER_A, location],
    );
    const before = await n(DOC_COUNTS);
    const line = { tenantProductRef: PRODUCT_A_ACTIVE, quantity: '1', stockingUnit: 'each', unitCost: '1' };
    expect(await errorOf(service().createReceipt(callerA(), STORE_A_X, receipt(supplierId, { lines: [{ ...line, stockingUnit: 'box' }] })))).toEqual({
      status: 400,
      code: 'validation_error',
    });
    expect(await errorOf(service().createReceipt(callerA(), STORE_A_X, receipt(supplierId, { lines: [{ ...line, quantity: '1.00001' }] })))).toEqual({
      status: 400,
      code: 'validation_error',
    });
    expect(await errorOf(service().createReceipt(callerA(), STORE_A_X, receipt(supplierId, { businessDate: '2099-01-01' })))).toEqual({
      status: 400,
      code: 'validation_error',
    });
    expect((await errorOf(service().createReceipt(callerA(), STORE_A_X, receipt(supplierId, { lines: [{ ...line, tenantProductRef: PRODUCT_B_ACTIVE }] })))).status).toBe(404);
    await service().updateSupplier(callerA(), supplierId, { version: 1, active: false });
    expect(await errorOf(service().createReceipt(callerA(), STORE_A_X, receipt(supplierId)))).toEqual({ status: 422, code: 'supplier_inactive' });
    expect(await n(DOC_COUNTS)).toBe(before);
  });

  it('a store_manager reaches only its stores; a non-member and another tenant get 404', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    const manager = callerA({ storeAccess: { kind: 'specific', storeIds: [STORE_A_X] } });
    expect((await errorOf(service('store_manager').createReceipt(manager, STORE_A_Y, receipt(supplierId)))).status).toBe(404);
    const ok = await service('store_manager').createReceipt(manager, STORE_A_X, receipt(supplierId));
    const receiptId = ok['receiptId'] as string;
    expect((await errorOf(service(null).createReceipt(callerA(), STORE_A_X, receipt(supplierId)))).status).toBe(404);
    expect((await errorOf(service().createReceipt(callerA(), STORE_B_X, receipt(supplierId)))).status).toBe(404);
    expect((await errorOf(service().getReceipt(callerB(), receiptId))).status).toBe(404);
    expect((await errorOf(service('store_manager').listReceipts(manager, STORE_A_Y, { supplierId: null, billing: null, pageToken: null, pageSize: null }))).status).toBe(404);
  });

  it('lists a store\'s receipts newest first, filtered and paged', async () => {
    if (skipped()) return;
    const s1 = await newSupplier();
    const s2 = await newSupplier();
    const r1 = (await service().createReceipt(callerA(), STORE_A_X, receipt(s1)))['receiptId'];
    const r2 = (await service().createReceipt(callerA(), STORE_A_X, receipt(s2)))['receiptId'];
    const r3 = (await service().createReceipt(callerA(), STORE_A_X, receipt(s1)))['receiptId'];
    await service().createReceipt(callerA(), STORE_A_Y, receipt(s1));
    const page = await service().listReceipts(callerA(), STORE_A_X, { supplierId: null, billing: 'unbilled', pageToken: null, pageSize: 2 });
    expect((page['items'] as { receiptId: string }[]).map((r) => r.receiptId)).toEqual([r3, r2]);
    const rest = await service().listReceipts(callerA(), STORE_A_X, {
      supplierId: null,
      billing: 'unbilled',
      pageToken: page['nextPageToken'] as string,
      pageSize: 2,
    });
    expect((rest['items'] as { receiptId: string }[]).map((r) => r.receiptId)).toEqual([r1]);
    const bySupplier = await service().listReceipts(callerA(), STORE_A_X, { supplierId: s1, billing: null, pageToken: null, pageSize: null });
    expect((bySupplier['items'] as { receiptId: string }[]).map((r) => r.receiptId)).toEqual([r3, r1]);
    const billed = await service().listReceipts(callerA(), STORE_A_X, { supplierId: null, billing: 'billed', pageToken: null, pageSize: null });
    expect(billed['items']).toEqual([]);
    expect(
      (await errorOf(service().listReceipts(callerA(), STORE_A_X, { supplierId: s1, billing: 'unbilled', pageToken: page['nextPageToken'] as string, pageSize: 2 })))
        .status,
    ).toBe(400);
  });
});

describe('RT-1691 goods receipts — posting on', () => {
  it('refuses an unmapped product or store warehouse (422 item_not_mapped) and writes nothing', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    await setPosting(TENANT_A, true, OWNER_A);
    const before = await n(DOC_COUNTS);
    expect(await errorOf(service().createReceipt(callerA(), STORE_A_X, receipt(supplierId)))).toEqual({ status: 422, code: 'item_not_mapped' });
    await admin.query(
      `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
       VALUES (gen_random_uuid(), $1, $2, 'RT1691-ITEM-A', 'confirmed', 'manual', $3, now())`,
      [TENANT_A, PRODUCT_A_ACTIVE, OWNER_A],
    );
    // The item is mapped now, the store warehouse is not.
    expect(await errorOf(service().createReceipt(callerA(), STORE_A_X, receipt(supplierId)))).toEqual({ status: 422, code: 'item_not_mapped' });
    expect(await n(DOC_COUNTS)).toBe(before);
  });

  it('writes the purchase_receipt intent over the frozen body and links the effects pending, in one transaction', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier('Cairo Wholesale');
    await setPosting(TENANT_A, true, OWNER_A);
    await admin.query(
      `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
       VALUES (gen_random_uuid(), $1, $2, 'RT1691-ITEM-A', 'confirmed', 'manual', $3, now())`,
      [TENANT_A, PRODUCT_A_ACTIVE, OWNER_A],
    );
    await admin.query(
      `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref)
       VALUES (gen_random_uuid(), $1, $2, 'stock', 'RT1691-Stores X - T')`,
      [TENANT_A, STORE_A_X],
    );
    const body = await service().createReceipt(callerA(), STORE_A_X, receipt(supplierId));
    const receiptId = body['receiptId'] as string;
    expect(body['posting']).toMatchObject({ status: 'pending' });

    const intent = await admin.query<{ id: string; status: string; external_id: string; payload_hash: string; store_id: string; source_ref_id: string }>(
      `SELECT id::text AS id, status, external_id, payload_hash, store_id::text AS store_id, source_ref_id::text AS source_ref_id
         FROM erpnext_posting_status WHERE kind = 'purchase_receipt'`,
    );
    expect(intent.rows).toHaveLength(1);
    const row = intent.rows[0]!;
    expect(row).toMatchObject({ status: 'pending', external_id: `goods_receipt:${receiptId}`, store_id: STORE_A_X, source_ref_id: receiptId });

    const head = (
      await admin.query(
        `SELECT supplier_name, supplier_tax_registration_number, currency_code, supplier_delivery_note, erpnext_warehouse_ref,
                posting_status_id::text AS posting_status_id,
                to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_at
           FROM goods_receipts WHERE id = $1`,
        [receiptId],
      )
    ).rows[0];
    expect(head).toMatchObject({ erpnext_warehouse_ref: 'RT1691-Stores X - T', posting_status_id: row.id });
    const lines = (
      await admin.query(
        `SELECT id::text AS id, quantity::text AS quantity, stocking_unit, unit_cost::text AS unit_cost, erpnext_item_ref
           FROM goods_receipt_lines WHERE receipt_id = $1 ORDER BY line_seq`,
        [receiptId],
      )
    ).rows;
    expect(lines.map((l) => l.erpnext_item_ref)).toEqual(['RT1691-ITEM-A']);
    const rebuilt = purchaseReceiptBody({
      receiptRef: receiptId,
      storeId: STORE_A_X,
      supplier: { supplierRef: supplierId, name: head.supplier_name, taxRegistrationNumber: head.supplier_tax_registration_number },
      recordedAt: head.recorded_at,
      supplierDeliveryNote: head.supplier_delivery_note,
      currencyCode: head.currency_code,
      warehouseRef: { doctype: 'Warehouse', name: head.erpnext_warehouse_ref },
      lines: lines.map((l) => ({ lineRef: l.id, erpnextItemRef: { doctype: 'Item' as const, name: l.erpnext_item_ref }, quantity: l.quantity, unit: l.stocking_unit, unitCost: atScale(l.unit_cost, 4)! })),
    });
    expect(row.payload_hash).toBe(purchasePayloadHash(rebuilt));
    expect(rebuilt.supplier).toEqual({ supplierRef: supplierId, name: 'Cairo Wholesale', taxRegistrationNumber: '123456789' });

    const effects = await admin.query<{ state: string; posting_status_id: string }>(
      `SELECT iei.state, iei.posting_status_id::text AS posting_status_id
         FROM inventory_effect_integration iei JOIN stock_movements sm ON sm.id = iei.effect_id
        WHERE sm.event_type = 'purchase_receipt' AND sm.event_ref_id = $1`,
      [receiptId],
    );
    expect(effects.rows).toEqual([{ state: 'pending', posting_status_id: row.id }]);
  });
});
