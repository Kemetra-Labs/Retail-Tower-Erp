/**
 * RT-1691 (W10 I-10b, second slice) — `SupplierInvoiceService` and `SupplierPaymentService` against real Postgres
 * (Testcontainers, every migration including 0154 and 0155, the NOBYPASSRLS `app_test` pool, so the FORCE RLS policies
 * decide). Seeds the T340 catalog isolation fixture (two tenants x two stores).
 *
 * What this proves:
 *   - a `receipts` invoice, posting off: bills its receipts in full at their received cost (the receipts turn
 *     `billed`), net amount, `unpaid`, no intent, audited; a receipt is billed once (422 `receipt_not_billable`), and
 *     only by its supplier;
 *   - nothing is written for a 4xx: 409 `duplicate_supplier_invoice`, 422 `total_mismatch`, 422 `vat_not_registered`
 *     (no tenant VAT switch yet, RT-1694), 400 due date before the invoice date;
 *   - a `direct` invoice, posting off: one inbound `purchase_receipt` movement per line at the store, keyed to the invoice;
 *   - posting on: a pending receipt is not billable; once posted, the `purchase_invoice` intent (`supplier_invoice:<id>`,
 *     no store) carries the hash of the body rebuilt from the frozen rows (`againstReceipts`); a `direct` invoice's
 *     intent carries the store warehouse and its effects are linked `pending`;
 *   - payments: allocations raise the invoices' paid amounts (`partly_paid` / `paid`, outstanding), 422
 *     `over_allocated`, 422 `invoice_not_payable` (another supplier), 422 `invoice_updating` (a pending invoice while
 *     posting is on; the RTV-42 rules are in supplier-balance.db.spec.ts), 400 for
 *     the method's store rule and an allocation sum other than `amount`; posting on writes the `supplier_payment`
 *     intent over the frozen body;
 *   - lists filter and page; another tenant's invoice is 404.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import 'reflect-metadata';

import { HttpException } from '@nestjs/common';
import { Pool } from 'pg';

import type { MembershipRepository, ResolvedContext } from '../../src/context';
import { purchasePostingSource } from '../../src/purchasing/purchase-posting.bodies';
import { atScale } from '../../src/purchasing/purchasing.money';
import {
  goodsReceiptExternalId,
  purchaseInvoiceBody,
  purchasePayloadHash,
  supplierInvoiceExternalId,
  supplierPaymentBody,
} from '../../src/purchasing/purchasing.posting';
import { PurchasingService, type PurchasingCaller } from '../../src/purchasing/purchasing.service';
import { SupplierInvoiceService, type CreateInvoiceInput } from '../../src/purchasing/supplier-invoices.service';
import { SupplierPaymentService, type CreatePaymentInput } from '../../src/purchasing/supplier-payments.service';
import { olderReturnRoute, setNoWriteOffLimit } from './__older-return-route';
import { startPgEnvOrSkip } from '../_helpers/device-module-app';
import { stopPgEnv, type PgTestEnv } from '../_helpers/postgres-container';
import { PRODUCT_A_ACTIVE, STORE_A_X, TENANT_A, TENANT_B, seedCatalogIsolationFixture } from '../catalog/__support__/isolation-harness';

const OWNER_A = '0a000000-0000-7000-8000-000000169111';
const OWNER_B = '0b000000-0000-7000-8000-000000169112';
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
const payments = (): SupplierPaymentService => new SupplierPaymentService(env!.app, memberships);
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

function directInvoice(supplierId: string): CreateInvoiceInput {
  seq += 1;
  return {
    basis: 'direct',
    supplierId,
    supplierInvoiceNumber: `DIR-${seq}`,
    invoiceDate: TODAY,
    dueDate: TODAY,
    vatApplies: false,
    supplierTotal: '7.50',
    storeId: STORE_A_X,
    lines: [{ tenantProductRef: PRODUCT_A_ACTIVE, quantity: '3', stockingUnit: 'each', unitCost: '2.5' }],
  };
}

function payment(supplierId: string, allocations: { invoiceId: string; amount: string }[], patch: Partial<CreatePaymentInput> = {}): CreatePaymentInput {
  const cents = allocations.reduce((s, a) => s + Math.round(Number(a.amount) * 100), 0);
  return { supplierId, businessDate: TODAY, method: 'bank_transfer', amount: (cents / 100).toFixed(2), allocations, ...patch };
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
     VALUES (gen_random_uuid(), $1, $2, 'RT1691D-ITEM-A', 'confirmed', 'manual', $3, now())`,
    [TENANT_A, PRODUCT_A_ACTIVE, OWNER_A],
  );
  await admin.query(
    `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref)
     VALUES (gen_random_uuid(), $1, $2, 'stock', 'RT1691D-Stores X - T')`,
    [TENANT_A, STORE_A_X],
  );
}

/** Mark the posting intent of `externalId` posted in ERPNext. */
async function markPosted(externalId: string): Promise<void> {
  await admin.query(`UPDATE erpnext_posting_status SET status = 'posted', document_ref = 'DOC-1' WHERE external_id = $1`, [externalId]);
}

/** A recent supplier balance reading (RTV-42) in which ERPNext still wants `amount` on the document. */
async function readBalance(externalId: string, amount: string): Promise<void> {
  const r = await admin.query<{ id: string }>(
    `INSERT INTO erpnext_supplier_balance_requests
       (id, tenant_id, status, currency_code, max_rows, expires_at, reported_at, observed_at, report_hash, applied, is_current)
     VALUES (gen_random_uuid(), $1, 'completed', 'EGP', 10000, now() + interval '5 minutes', now(), now(), repeat('a', 64), true, true)
     RETURNING id::text AS id`,
    [TENANT_A],
  );
  await admin.query(
    `INSERT INTO erpnext_supplier_balance_documents
       (tenant_id, request_id, document_name, source_system, document_kind, document_id, cancelled, outstanding_amount)
     VALUES ($1, $2, 'DOC-1', 'retail-tower', 'supplier_invoice', split_part($3, ':', 2)::uuid, false, $4)`,
    [TENANT_A, r.rows[0]!.id, externalId, amount],
  );
}

/** Return `quantity` of the only line of a receipt to its supplier. */
async function returnGoods(receiptId: string, quantity: string): Promise<void> {
  const line = await admin.query<{ id: string }>(`SELECT id::text AS id FROM goods_receipt_lines WHERE receipt_id = $1`, [receiptId]);
  await setNoWriteOffLimit(admin, TENANT_A, OWNER_A);
  await returns().createReturn(callerA(), STORE_A_X, {
    receiptId,
    businessDate: TODAY,
    reason: 'damaged',
    lines: [{ receiptLineRef: line.rows[0]!.id, quantity }],
  });
}

/** A posted goods receipt of 2 x 5.25, with purchase posting on. */
async function postedReceipt(supplierId: string): Promise<string> {
  const r = await newReceipt(supplierId);
  await markPosted(goodsReceiptExternalId(r));
  return r;
}

const DOC_COUNTS = `SELECT (SELECT count(*) FROM supplier_invoices) + (SELECT count(*) FROM supplier_invoice_lines)
  + (SELECT count(*) FROM supplier_payments) + (SELECT count(*) FROM supplier_payment_allocations)
  + (SELECT count(*) FROM goods_receipts WHERE invoice_id IS NOT NULL)
  + (SELECT count(*) FROM erpnext_posting_status WHERE kind IN ('purchase_invoice', 'supplier_payment')) AS n`;

beforeAll(async () => {
  env = await startPgEnvOrSkip('RT-1691 supplier documents');
  if (env === null) return;
  admin = new Pool({ connectionString: env.adminUri });
  await seedCatalogIsolationFixture(env);
  await admin.query(
    `INSERT INTO users (id, email, password_hash) VALUES ($1, 'rt1691d-a@fixture.invalid', NULL), ($2, 'rt1691d-b@fixture.invalid', NULL)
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
  for (const sql of [
    `DELETE FROM erpnext_supplier_balance_documents`,
    `DELETE FROM erpnext_supplier_balance_requests`,
    `DELETE FROM supplier_payment_allocations`,
    `DELETE FROM supplier_payments`,
    // RTV-46: the request behind a return is append-only.
    `SET session_replication_role = replica; DELETE FROM supplier_return_request_lines; DELETE FROM supplier_return_requests; DELETE FROM write_off_request_lines; DELETE FROM write_off_requests; SET session_replication_role = DEFAULT`,
    `DELETE FROM supplier_return_lines`,
    `DELETE FROM supplier_returns`,
    `DELETE FROM tenant_inventory_settings`,
    `DELETE FROM supplier_invoice_lines`,
    `UPDATE goods_receipts SET invoice_id = NULL`,
    `DELETE FROM supplier_invoices`,
    `DELETE FROM goods_receipt_lines`,
    `DELETE FROM goods_receipts`,
    `DELETE FROM suppliers`,
    `DELETE FROM inventory_effect_integration WHERE effect_id IN (SELECT id FROM stock_movements WHERE event_type IN ('purchase_receipt', 'purchase_return'))`,
    `DELETE FROM stock_movements WHERE event_type IN ('purchase_receipt', 'purchase_return')`,
    `DELETE FROM erpnext_posting_status WHERE kind IN ('purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return')`,
    `DELETE FROM erpnext_item_map WHERE erpnext_item_ref LIKE 'RT1691D-%'`,
    `DELETE FROM erpnext_warehouse_map WHERE erpnext_warehouse_ref LIKE 'RT1691D-%'`,
    `DELETE FROM tenant_purchasing_settings`,
  ]) {
    await admin.query(sql);
  }
});

describe('RT-1691 supplier invoices — posting off', () => {
  it('bills receipts in full at their received cost, once, and audits it', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    const r1 = await newReceipt(supplierId);
    const r2 = await newReceipt(supplierId);
    const body = await invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [r2, r1], { note: 'March' }));
    expect(body).toMatchObject({
      basis: 'receipts',
      supplierId,
      storeId: null,
      receiptIds: [r2, r1],
      vatApplies: false,
      netAmount: '21.000000',
      vatAmount: null,
      supplierTotal: '21.000000',
      paidAmount: '0.000000',
      outstandingAmount: '21.000000',
      payment: 'unpaid',
      note: 'March',
      posting: { status: 'not_enabled' },
    });
    const lines = body['lines'] as Record<string, unknown>[];
    expect(lines.map((l) => [l['receiptId'], l['quantity'], l['unitCost'], l['lineCost']])).toEqual([
      [r2, '2.0000', '5.250000', '10.500000'],
      [r1, '2.0000', '5.250000', '10.500000'],
    ]);
    const invoiceId = body['invoiceId'] as string;
    expect(await purchasing().getReceipt(callerA(), r1)).toMatchObject({ billing: 'billed', invoiceId });
    expect(await n(`SELECT count(*) FROM audit_events WHERE action = 'purchasing.supplier_invoice.recorded' AND target_id = $1`, [invoiceId])).toBe(1);
    expect(await n(`SELECT count(*) FROM erpnext_posting_status WHERE kind = 'purchase_invoice'`)).toBe(0);
    expect(await invoices().getInvoice(callerA(), invoiceId)).toEqual(body);

    expect(await errorOf(invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [r1])))).toEqual({
      status: 422,
      code: 'receipt_not_billable',
    });
    const other = await newSupplier();
    const r3 = await newReceipt(supplierId);
    expect(await errorOf(invoices().createInvoice(callerA(), receiptsInvoice(other, [r3])))).toEqual({
      status: 422,
      code: 'receipt_not_billable',
    });
    expect(await errorOf(invoices().getInvoice(callerB(), invoiceId))).toEqual({ status: 404, code: undefined });
  });

  it('writes nothing for a 4xx (duplicate number, total, VAT, due date)', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    const first = await newReceipt(supplierId);
    await invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [first], { supplierInvoiceNumber: 'A-100' }));
    const r = await newReceipt(supplierId);
    const before = await n(DOC_COUNTS);
    const cases: [Partial<CreateInvoiceInput>, number, string][] = [
      [{ supplierInvoiceNumber: 'A-100' }, 409, 'duplicate_supplier_invoice'],
      [{ supplierTotal: '10.52' }, 422, 'total_mismatch'],
      [{ vatApplies: true, supplierTotal: '11.97' }, 422, 'vat_not_registered'],
      [{ dueDate: '2000-01-01' }, 400, 'validation_error'],
    ];
    for (const [patch, status, code] of cases) {
      expect(await errorOf(invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [r], patch)))).toEqual({ status, code });
    }
    expect(await n(DOC_COUNTS)).toBe(before);
    // Within 0.01 per line is accepted.
    await invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [r], { supplierTotal: '10.51' }));
  });

  it('a direct invoice receives its lines at the store, keyed to the invoice', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    const body = await invoices().createInvoice(callerA(), directInvoice(supplierId));
    expect(body).toMatchObject({ basis: 'direct', storeId: STORE_A_X, receiptIds: [], netAmount: '7.500000', posting: { status: 'not_enabled' } });
    const moves = await admin.query<{ movement_type: string; quantity: string; state: string }>(
      `SELECT sm.movement_type, sm.quantity::text AS quantity, iei.state
         FROM stock_movements sm JOIN inventory_effect_integration iei ON iei.effect_id = sm.id
        WHERE sm.event_type = 'purchase_receipt' AND sm.event_ref_id = $1`,
      [body['invoiceId']],
    );
    expect(moves.rows).toEqual([{ movement_type: 'inbound', quantity: '3.0000', state: 'not_posted' }]);
  });

  it('lists newest first, filtered by supplier and payment state, paged', async () => {
    if (skipped()) return;
    const s1 = await newSupplier();
    const s2 = await newSupplier();
    const a = await invoices().createInvoice(callerA(), directInvoice(s1));
    const b = await invoices().createInvoice(callerA(), directInvoice(s1));
    await invoices().createInvoice(callerA(), directInvoice(s2));
    await payments().createPayment(callerA(), payment(s1, [{ invoiceId: a['invoiceId'] as string, amount: '7.50' }]));
    const page1 = await invoices().listInvoices(callerA(), { supplierId: s1, payment: null, pageToken: null, pageSize: 1 });
    expect((page1['items'] as Record<string, unknown>[]).map((i) => i['invoiceId'])).toEqual([b['invoiceId']]);
    const page2 = await invoices().listInvoices(callerA(), {
      supplierId: s1,
      payment: null,
      pageToken: page1['nextPageToken'] as string,
      pageSize: 1,
    });
    expect((page2['items'] as Record<string, unknown>[]).map((i) => i['invoiceId'])).toEqual([a['invoiceId']]);
    const paid = await invoices().listInvoices(callerA(), { supplierId: null, payment: 'paid', pageToken: null, pageSize: null });
    expect((paid['items'] as Record<string, unknown>[]).map((i) => i['invoiceId'])).toEqual([a['invoiceId']]);
    expect(
      await errorOf(invoices().listInvoices(callerA(), { supplierId: s2, payment: null, pageToken: page1['nextPageToken'] as string, pageSize: 1 })),
    ).toEqual({ status: 400, code: 'validation_error' });
  });
});

describe('RT-1691 supplier invoices — posting on', () => {
  it('bills only a posted receipt and writes the purchase_invoice intent over the frozen body', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    await setPosting(true);
    await mapErp();
    const r = await newReceipt(supplierId);
    expect(await errorOf(invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [r])))).toEqual({
      status: 422,
      code: 'receipt_not_billable',
    });
    await markPosted(goodsReceiptExternalId(r));
    const body = await invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [r]));
    const invoiceId = body['invoiceId'] as string;
    expect(body['posting']).toMatchObject({ status: 'pending' });
    const intent = (
      await admin.query<{ id: string; store_id: string | null; payload_hash: string; source_ref_id: string }>(
        `SELECT id::text AS id, store_id::text AS store_id, payload_hash, source_ref_id::text AS source_ref_id
           FROM erpnext_posting_status WHERE external_id = $1 AND kind = 'purchase_invoice'`,
        [supplierInvoiceExternalId(invoiceId)],
      )
    ).rows[0]!;
    expect(intent).toMatchObject({ store_id: null, source_ref_id: invoiceId });
    const head = (
      await admin.query(
        `SELECT supplier_invoice_number, due_date::text AS due_date, currency_code, supplier_total::text AS supplier_total,
                posting_status_id::text AS posting_status_id,
                to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_at
           FROM supplier_invoices WHERE id = $1`,
        [invoiceId],
      )
    ).rows[0];
    expect(head.posting_status_id).toBe(intent.id);
    const lines = (
      await admin.query(
        `SELECT id::text AS id, receipt_line_id::text AS receipt_line_id, erpnext_item_ref, quantity::text AS quantity,
                stocking_unit, unit_cost::text AS unit_cost
           FROM supplier_invoice_lines WHERE invoice_id = $1 ORDER BY line_seq`,
        [invoiceId],
      )
    ).rows;
    const rebuilt = purchaseInvoiceBody({
      invoiceRef: invoiceId,
      basis: 'receipts',
      supplier: { supplierRef: supplierId, name: body['supplierName'] as string, taxRegistrationNumber: '987654321' },
      supplierInvoiceNumber: head.supplier_invoice_number,
      dueDate: head.due_date,
      recordedAt: head.recorded_at,
      currencyCode: head.currency_code,
      vatApplies: false,
      supplierTotal: atScale(head.supplier_total, 2)!,
      againstReceipts: [goodsReceiptExternalId(r)],
      lines: lines.map((l) => ({
        lineRef: l.id,
        receiptLineRef: l.receipt_line_id,
        erpnextItemRef: { doctype: 'Item' as const, name: l.erpnext_item_ref },
        quantity: l.quantity,
        unit: l.stocking_unit,
        unitCost: atScale(l.unit_cost, 4)!,
      })),
    });
    expect(lines.map((l) => l.erpnext_item_ref)).toEqual(['RT1691D-ITEM-A']);
    expect(intent.payload_hash).toBe(purchasePayloadHash(rebuilt));
  });

  it('a direct invoice freezes the warehouse and links its effects pending', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    await setPosting(true);
    expect(await errorOf(invoices().createInvoice(callerA(), directInvoice(supplierId)))).toEqual({ status: 422, code: 'item_not_mapped' });
    await mapErp();
    const body = await invoices().createInvoice(callerA(), directInvoice(supplierId));
    const invoiceId = body['invoiceId'] as string;
    const row = (
      await admin.query(`SELECT erpnext_warehouse_ref, posting_status_id::text AS posting_status_id FROM supplier_invoices WHERE id = $1`, [invoiceId])
    ).rows[0];
    expect(row.erpnext_warehouse_ref).toBe('RT1691D-Stores X - T');
    const effects = await admin.query<{ state: string; posting_status_id: string }>(
      `SELECT iei.state, iei.posting_status_id::text AS posting_status_id
         FROM inventory_effect_integration iei JOIN stock_movements sm ON sm.id = iei.effect_id
        WHERE sm.event_ref_id = $1`,
      [invoiceId],
    );
    expect(effects.rows).toEqual([{ state: 'pending', posting_status_id: row.posting_status_id }]);
  });
});

describe('RTV-80 goods returned before the bill', () => {
  async function ready(): Promise<string> {
    const supplierId = await newSupplier();
    await setPosting(true);
    await mapErp();
    return supplierId;
  }

  it('bills what was received less what was returned, and posts that quantity', async () => {
    if (skipped()) return;
    const supplierId = await ready();
    const r = await postedReceipt(supplierId);
    await returnGoods(r, '1');
    const body = await invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [r], { supplierTotal: '5.25' }));
    expect(body).toMatchObject({
      netAmount: '5.250000',
      supplierTotal: '5.250000',
      lines: [{ quantity: '1.0000', unitCost: '5.250000', lineCost: '5.250000' }],
    });
    const intent = await admin.query<{ payload_hash: string }>(
      `SELECT payload_hash FROM erpnext_posting_status WHERE external_id = $1`,
      [supplierInvoiceExternalId(body['invoiceId'] as string)],
    );
    const rebuilt = await purchasePostingSource(admin, 'purchase_invoice', body['invoiceId'] as string);
    expect(rebuilt!.body).toMatchObject({ supplierTotal: '5.25', lines: [{ quantity: '1.0000' }] });
    expect(intent.rows[0]!.payload_hash).toBe(rebuilt!.payloadHash);
  });

  it('refuses a bill for the full received amount and records nothing', async () => {
    if (skipped()) return;
    const supplierId = await ready();
    const r = await postedReceipt(supplierId);
    await returnGoods(r, '1');
    const before = await n(DOC_COUNTS);
    expect(await errorOf(invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [r])))).toEqual({
      status: 422,
      code: 'returned_goods_billed',
    });
    // Any other wrong total is still a mismatch.
    expect(await errorOf(invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [r], { supplierTotal: '8.00' })))).toEqual({
      status: 422,
      code: 'total_mismatch',
    });
    expect(await n(DOC_COUNTS)).toBe(before);
  });

  it('leaves a receipt returned in full out: it cannot be billed, alone or with others', async () => {
    if (skipped()) return;
    const supplierId = await ready();
    const gone = await postedReceipt(supplierId);
    const kept = await postedReceipt(supplierId);
    await returnGoods(gone, '2');
    for (const [ids, total] of [[[gone], '0.00'], [[gone, kept], '10.50']] as const) {
      expect(await errorOf(invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [...ids], { supplierTotal: total })))).toEqual({
        status: 422,
        code: 'receipt_not_billable',
      });
    }
    await invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [kept]));
  });

  it('refuses a full bill even when the return fits inside the tolerance', async () => {
    if (skipped()) return;
    const supplierId = await ready();
    const r = await postedReceipt(supplierId);
    // 0.001 x 5.25 is 0.01 returned: the full 10.50 is within 0.01 of the net, and still bills it.
    await returnGoods(r, '0.001');
    expect(await errorOf(invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [r])))).toEqual({
      status: 422,
      code: 'returned_goods_billed',
    });
    await invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [r], { supplierTotal: '10.49' }));
  });

  it('waits for a return of goods that already left to be approved or rejected', async () => {
    if (skipped()) return;
    const supplierId = await ready();
    const r = await postedReceipt(supplierId);
    const line = await admin.query<{ id: string }>(`SELECT id::text AS id FROM goods_receipt_lines WHERE receipt_id = $1`, [r]);
    // The starting write-off limit: every return waits.
    const asked = await returns().create(callerA(), STORE_A_X, {
      receiptId: r,
      businessDate: TODAY,
      reason: 'damaged',
      lines: [{ receiptLineRef: line.rows[0]!.id, quantity: '1' }],
      goodsLeft: true,
    });
    expect(asked.state).toBe('pending');
    expect(await errorOf(invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [r])))).toEqual({
      status: 422,
      code: 'return_waiting_approval',
    });
  });

  it('while posting is off, bills in full and the balance subtracts the return', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    const r = await newReceipt(supplierId);
    await returnGoods(r, '1');
    const body = await invoices().createInvoice(callerA(), receiptsInvoice(supplierId, [r]));
    expect(body).toMatchObject({ netAmount: '10.500000', outstandingAmount: '5.250000', lines: [{ quantity: '2.0000' }] });
  });
});

describe('RT-1691 supplier payments', () => {
  it('allocates to invoices, tracks paid and outstanding, and refuses over-allocation', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    const inv = await invoices().createInvoice(callerA(), directInvoice(supplierId));
    const invoiceId = inv['invoiceId'] as string;
    const p = await payments().createPayment(
      callerA(),
      payment(supplierId, [{ invoiceId, amount: '3' }], { method: 'cash', storeId: STORE_A_X, reference: 'R-1' }),
    );
    expect(p).toMatchObject({
      supplierId,
      method: 'cash',
      storeId: STORE_A_X,
      amount: '3.000000',
      reference: 'R-1',
      allocations: [{ invoiceId, amount: '3.000000' }],
      posting: { status: 'not_enabled' },
    });
    expect(await invoices().getInvoice(callerA(), invoiceId)).toMatchObject({
      paidAmount: '3.000000',
      outstandingAmount: '4.500000',
      payment: 'partly_paid',
    });
    expect(await n(`SELECT count(*) FROM audit_events WHERE action = 'purchasing.supplier_payment.recorded' AND target_id = $1`, [p['paymentId']])).toBe(1);

    const before = await n(DOC_COUNTS);
    const other = await newSupplier();
    const otherInv = await invoices().createInvoice(callerA(), directInvoice(other));
    const mid = await n(DOC_COUNTS);
    expect(mid).toBeGreaterThan(before);
    const cases: [CreatePaymentInput, number, string][] = [
      [payment(supplierId, [{ invoiceId, amount: '4.51' }]), 422, 'over_allocated'],
      [payment(supplierId, [{ invoiceId: otherInv['invoiceId'] as string, amount: '1' }]), 422, 'invoice_not_payable'],
      [payment(supplierId, [{ invoiceId, amount: '1' }], { amount: '2' }), 400, 'validation_error'],
      [payment(supplierId, [{ invoiceId, amount: '1' }], { method: 'cash' }), 400, 'validation_error'],
      [payment(supplierId, [{ invoiceId, amount: '1' }], { storeId: STORE_A_X }), 400, 'validation_error'],
      [payment(supplierId, [{ invoiceId, amount: '1' }, { invoiceId, amount: '1' }]), 400, 'validation_error'],
    ];
    for (const [input, status, code] of cases) {
      expect(await errorOf(payments().createPayment(callerA(), input))).toEqual({ status, code });
    }
    expect(await n(DOC_COUNTS)).toBe(mid);
    await payments().createPayment(callerA(), payment(supplierId, [{ invoiceId, amount: '4.5' }]));
    expect(await invoices().getInvoice(callerA(), invoiceId)).toMatchObject({ outstandingAmount: '0.000000', payment: 'paid' });

    const list = await payments().listPayments(callerA(), { supplierId, pageToken: null, pageSize: 1 });
    expect(list['items']).toHaveLength(1);
    expect(list['nextPageToken']).toEqual(expect.any(String));
  });

  it('posting on: pays only a posted invoice and writes the supplier_payment intent over the frozen body', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    await setPosting(true);
    await mapErp();
    const inv = await invoices().createInvoice(callerA(), directInvoice(supplierId));
    const invoiceId = inv['invoiceId'] as string;
    expect(await errorOf(payments().createPayment(callerA(), payment(supplierId, [{ invoiceId, amount: '7.5' }])))).toEqual({
      status: 422,
      code: 'invoice_updating',
    });
    await markPosted(supplierInvoiceExternalId(invoiceId));
    await readBalance(supplierInvoiceExternalId(invoiceId), '7.5');
    const p = await payments().createPayment(callerA(), payment(supplierId, [{ invoiceId, amount: '7.5' }], { reference: 'TRX-9' }));
    const paymentId = p['paymentId'] as string;
    expect(p['posting']).toMatchObject({ status: 'pending' });
    const intent = (
      await admin.query<{ payload_hash: string; store_id: string | null }>(
        `SELECT payload_hash, store_id::text AS store_id FROM erpnext_posting_status WHERE external_id = $1 AND kind = 'supplier_payment'`,
        [`supplier_payment:${paymentId}`],
      )
    ).rows[0]!;
    expect(intent.store_id).toBeNull();
    const rebuilt = supplierPaymentBody({
      paymentRef: paymentId,
      supplier: { supplierRef: supplierId, name: p['supplierName'] as string, taxRegistrationNumber: '987654321' },
      method: 'bank_transfer',
      storeId: null,
      reference: 'TRX-9',
      recordedAt: p['recordedAt'] as string,
      currencyCode: p['currencyCode'] as string,
      amount: '7.50',
      allocations: [{ invoiceExternalId: supplierInvoiceExternalId(invoiceId), amount: '7.50' }],
    });
    expect(intent.payload_hash).toBe(purchasePayloadHash(rebuilt));
  });
});
