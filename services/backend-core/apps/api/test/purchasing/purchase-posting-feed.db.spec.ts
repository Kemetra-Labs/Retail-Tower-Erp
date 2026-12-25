/**
 * RT-1691 (W10 I-10b, fourth slice) — purchase documents on the ERP posting feed and the tenant's purchase posting
 * switch, against real Postgres (Testcontainers, every migration, the NOBYPASSRLS `app_test` pool, so the FORCE RLS
 * policies decide). Seeds the T340 catalog isolation fixture.
 *
 * What this proves:
 *   - with posting on, a goods receipt, its invoice, a payment of that invoice and a return are each offered once on
 *     the feed as their purchase kind, with the body rebuilt from the frozen rows under its one body key and the
 *     stored `payloadHash`; a `posted` ack confirms the receipt's stock effect and settles the document;
 *   - every offered item, a `direct` invoice included, is valid against the frozen contract, and an amount the contract
 *     cannot carry exactly is refused when the document is recorded, only while posting is on;
 *   - a frozen row that drifted from the stored hash is never offered: the row is re-offered under the retry budget;
 *   - (RTV-79) a refused document is offered again once its cause is fixed, with the same amounts and under a new
 *     resolution version; a payment, a document that needs reconciliation and one of a tenant with posting off never are;
 *   - the switch fails closed: no Connector evidence, the purchase kinds not reported, no recent supplier balance reading
 *     (RTV-42) or documents recorded while off each block switching on; switching off is refused while a purchase posting is open; only owner or tenant_admin.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import 'reflect-metadata';

import { HttpException } from '@nestjs/common';
import { Pool } from 'pg';

import { ErpnextPostingService } from '../../src/erp-sync/erpnext-posting/erpnext-posting.service';
import type { FeedWorkItem } from '../../src/erp-sync/erpnext-posting/posting-work-item.projection';
import type { MembershipRepository, ResolvedContext } from '../../src/context';
import { ErpnextReconciliationService, RepairNotFoundError } from '../../src/erp-sync/erpnext-reconciliation/erpnext-reconciliation.service';
import { purchaseFeedAdapter } from '../../src/purchasing/purchase-posting.resend';
import { PurchasePostingActivationService } from '../../src/purchasing/purchase-posting-activation.service';
import { purchasePayloadHash } from '../../src/purchasing/purchasing.posting';
import { PurchasingService, type PurchasingCaller } from '../../src/purchasing/purchasing.service';
import { SupplierInvoiceService } from '../../src/purchasing/supplier-invoices.service';
import { SupplierPaymentService } from '../../src/purchasing/supplier-payments.service';
import { olderReturnRoute, setNoWriteOffLimit } from './__older-return-route';
import { workItemValidator } from '../_helpers/posting-feed-validator';
import { startPgEnvOrSkip } from '../_helpers/device-module-app';
import { stopPgEnv, type PgTestEnv } from '../_helpers/postgres-container';
import {
  PRODUCT_A_ACTIVE,
  STORE_A_X,
  TENANT_A,
  TENANT_B,
  seedCatalogIsolationFixture,
} from '../catalog/__support__/isolation-harness';

const OWNER_A = '0a000000-0000-7000-8000-000000169131';
const TODAY = new Date().toISOString().slice(0, 10);
const ALL_KINDS = [
  'sale_post',
  'reversal',
  'inventory_count',
  'transfer_dispatch',
  'transfer_receive',
];
const PURCHASE_KINDS = [
  'purchase_receipt',
  'purchase_invoice',
  'supplier_payment',
  'purchase_return',
];

let env: PgTestEnv | null = null;
let admin: Pool;
let role = 'owner';

const skipped = (): boolean => env === null;

function callerA(): PurchasingCaller {
  const context = {
    userId: OWNER_A,
    tenantId: TENANT_A,
    storeId: null,
    isPlatformAdmin: false,
    source: 'session',
    storeAccess: { kind: 'all' },
  };
  return {
    tenantId: TENANT_A,
    userId: OWNER_A,
    context: context as unknown as ResolvedContext,
    requestId: null,
  };
}

const memberships = {
  findRoleCodeForUserInTenant: async () => role,
} as unknown as MembershipRepository;
const purchasing = (): PurchasingService => new PurchasingService(env!.app, memberships);
const invoices = (): SupplierInvoiceService => new SupplierInvoiceService(env!.app, memberships);
const payments = (): SupplierPaymentService => new SupplierPaymentService(env!.app, memberships);
const returns = () => olderReturnRoute(env!.app, memberships);
const activation = (): PurchasePostingActivationService =>
  new PurchasePostingActivationService(env!.app, memberships);
const feed = (): ErpnextPostingService =>
  new ErpnextPostingService(env!.app, undefined, purchaseFeedAdapter);

async function errorOf(
  work: Promise<unknown>,
): Promise<{ status: number; code: string | undefined }> {
  const err = await work.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(err instanceof HttpException))
    throw new Error(`expected an HttpException, got ${String(err)}`);
  const body = err.getResponse() as { code?: string };
  return { status: err.getStatus(), code: typeof body === 'object' ? body.code : undefined };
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
     VALUES (gen_random_uuid(), $1, $2, 'RT1691F-ITEM-A', 'confirmed', 'manual', $3, now())`,
    [TENANT_A, PRODUCT_A_ACTIVE, OWNER_A],
  );
  await admin.query(
    `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref)
     VALUES (gen_random_uuid(), $1, $2, 'stock', 'RT1691F-Stores X - T')`,
    [TENANT_A, STORE_A_X],
  );
}

async function connectorEvidence(kinds: string[] | null): Promise<void> {
  await admin.query(`DELETE FROM connector_health WHERE tenant_id = $1`, [TENANT_A]);
  await admin.query(`DELETE FROM connector_registration WHERE tenant_id = $1`, [TENANT_A]);
  const reg = '0c200000-0000-7000-8000-00000c1691f1';
  await admin.query(
    `INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by)
     VALUES ($1, $2, 'T', 'erp-t.test', 'pilot', $3)`,
    [reg, TENANT_A, OWNER_A],
  );
  await admin.query(
    `INSERT INTO connector_health (id, tenant_id, connector_registration_id, last_seen_at, accepted_work_item_kinds,
                                   back_dated_role_status, back_dated_role_reported_at)
     VALUES (gen_random_uuid(), $1, $2, now(), $3::text[], 'verified', now())`,
    [TENANT_A, reg, kinds],
  );
}

/** A recent supplier balance reading (RTV-42); with `open`, ERPNext still wants that much on the document. */
async function readBalances(open?: { externalId: string; amount: string }): Promise<void> {
  const r = await admin.query<{ id: string }>(
    `INSERT INTO erpnext_supplier_balance_requests
       (id, tenant_id, status, currency_code, max_rows, expires_at, reported_at, observed_at, report_hash, applied, is_current)
     VALUES (gen_random_uuid(), $1, 'completed', 'EGP', 10000, now() + interval '5 minutes', now(), now(), repeat('a', 64), true, true)
     RETURNING id::text AS id`,
    [TENANT_A],
  );
  if (open === undefined) return;
  await admin.query(
    `INSERT INTO erpnext_supplier_balance_documents
       (tenant_id, request_id, document_name, source_system, document_kind, document_id, cancelled, outstanding_amount)
     VALUES ($1, $2, 'DOC-1', 'retail-tower', 'supplier_invoice', split_part($3, ':', 2)::uuid, false, $4)`,
    [TENANT_A, r.rows[0]!.id, open.externalId, open.amount],
  );
}

/** Pull the whole pending feed and keep the purchase items. */
async function pullPurchases(): Promise<FeedWorkItem[]> {
  const page = await feed().pullPostings<FeedWorkItem>({
    tenantId: TENANT_A,
    since: null,
    limit: 500,
  });
  return page.items.filter((i) => PURCHASE_KINDS.includes(i.kind));
}

const validate = workItemValidator();

/** Every item is a valid `PostingWorkItem` of the frozen contract: the Connector refuses any other (RTV-31 c20787). */
function expectContract(...items: FeedWorkItem[]): void {
  for (const item of items) {
    expect({ kind: item.kind, valid: validate(item), errors: validate.errors ?? [] }).toEqual({ kind: item.kind, valid: true, errors: [] });
  }
}

/** The Connector echoes the version of the offer it answers. */
const versionOf = (item: FeedWorkItem): { resolutionVersion?: number } =>
  'resolutionVersion' in item && item.resolutionVersion !== undefined ? { resolutionVersion: item.resolutionVersion } : {};

async function ackPosted(item: FeedWorkItem, doctype: string): Promise<void> {
  await feed().ackOutcome({
    tenantId: TENANT_A,
    workItemRef: item.workItemRef,
    outcome: 'posted',
    documentRef: { doctype, name: `${doctype}-1` },
    ...versionOf(item),
  });
}

beforeAll(async () => {
  env = await startPgEnvOrSkip('RT-1691 purchase posting feed');
  if (env === null) return;
  admin = new Pool({ connectionString: env.adminUri });
  await seedCatalogIsolationFixture(env);
  await admin.query(
    `INSERT INTO users (id, email, password_hash) VALUES ($1, 'rt1691f-a@fixture.invalid', NULL) ON CONFLICT DO NOTHING`,
    [OWNER_A],
  );
  await setNoWriteOffLimit(admin, TENANT_A, OWNER_A);
}, 240_000);

afterAll(async () => {
  if (admin) await admin.end();
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  if (skipped()) return;
  role = 'owner';
  for (const sql of [
    `DELETE FROM erpnext_supplier_balance_documents`,
    `DELETE FROM erpnext_supplier_balance_requests`,
    `DELETE FROM erpnext_posting_waits`,
    // RTV-46: the request behind a return is append-only.
    `SET session_replication_role = replica; DELETE FROM supplier_return_request_lines; DELETE FROM supplier_return_requests; DELETE FROM write_off_request_lines; DELETE FROM write_off_requests; SET session_replication_role = DEFAULT`,
    `DELETE FROM supplier_return_lines`,
    `DELETE FROM supplier_returns`,
    `DELETE FROM supplier_payment_allocations`,
    `DELETE FROM supplier_payments`,
    `DELETE FROM supplier_invoice_lines`,
    `UPDATE goods_receipts SET invoice_id = NULL`,
    `DELETE FROM supplier_invoices`,
    `DELETE FROM goods_receipt_lines`,
    `DELETE FROM goods_receipts`,
    `DELETE FROM suppliers`,
    `DELETE FROM inventory_effect_integration WHERE effect_id IN (SELECT id FROM stock_movements WHERE event_type IN ('purchase_receipt', 'purchase_return'))`,
    `DELETE FROM stock_movements WHERE event_type IN ('purchase_receipt', 'purchase_return')`,
    `DELETE FROM erpnext_posting_status WHERE kind IN ('purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return')`,
    `DELETE FROM erpnext_item_map WHERE erpnext_item_ref LIKE 'RT1691F-%'`,
    `DELETE FROM erpnext_warehouse_map WHERE erpnext_warehouse_ref LIKE 'RT1691F-%'`,
    `DELETE FROM tenant_purchasing_settings`,
    `DELETE FROM connector_health WHERE tenant_id = '${TENANT_A}'`,
    `DELETE FROM connector_registration WHERE tenant_id = '${TENANT_A}'`,
  ]) {
    await admin.query(sql);
  }
});

async function postedReceipt(): Promise<{
  supplierId: string;
  receiptId: string;
  lineRef: string;
}> {
  const s = await purchasing().createSupplier(callerA(), {
    name: 'Feed Supplier',
    taxRegistrationNumber: '987654321',
  });
  const supplierId = s['supplierId'] as string;
  const r = await purchasing().createReceipt(callerA(), STORE_A_X, {
    supplierId,
    businessDate: TODAY,
    lines: [
      { tenantProductRef: PRODUCT_A_ACTIVE, quantity: '2', stockingUnit: 'each', unitCost: '5.25' },
    ],
  });
  const receiptId = r['receiptId'] as string;
  const lineRef = (r['lines'] as Record<string, unknown>[])[0]!['lineRef'] as string;
  return { supplierId, receiptId, lineRef };
}

describe('purchase documents on the posting feed', () => {
  it('offers each document once under its kind with the frozen body and hash, and a posted ack settles it', async () => {
    if (skipped()) return;
    await mapErp();
    await setPosting(true);
    const { supplierId, receiptId, lineRef } = await postedReceipt();

    const [receiptItem, ...rest] = await pullPurchases();
    expect(rest).toHaveLength(0);
    expectContract(receiptItem!);
    expect(receiptItem).toMatchObject({
      kind: 'purchase_receipt',
      externalId: `goods_receipt:${receiptId}`,
      businessDate: TODAY,
    });
    const body = (receiptItem as unknown as Record<string, Record<string, unknown>>)[
      'purchaseReceipt'
    ]!;
    expect(body).toMatchObject({
      receiptRef: receiptId,
      storeId: STORE_A_X,
      warehouseRef: { doctype: 'Warehouse', name: 'RT1691F-Stores X - T' },
    });
    expect(body['lines']).toEqual([
      {
        lineRef,
        erpnextItemRef: { doctype: 'Item', name: 'RT1691F-ITEM-A' },
        quantity: '2.0000',
        unit: 'each',
        unitCost: '5.2500',
      },
    ]);
    expect(purchasePayloadHash(body)).toBe(receiptItem!.payloadHash);
    expect(
      Object.keys(receiptItem!).filter((k) =>
        ['purchaseInvoice', 'supplierPayment', 'purchaseReturn', 'sale'].includes(k),
      ),
    ).toEqual([]);

    await ackPosted(receiptItem!, 'Purchase Receipt');
    const effect = await admin.query<{ state: string }>(
      `SELECT i.state FROM inventory_effect_integration i JOIN stock_movements m ON m.id = i.effect_id
        WHERE m.event_type = 'purchase_receipt' AND m.event_ref_id = $1`,
      [receiptId],
    );
    expect(effect.rows.map((x) => x.state)).toEqual(['confirmed']);
    expect(await pullPurchases()).toHaveLength(0);

    const inv = await invoices().createInvoice(callerA(), {
      basis: 'receipts',
      supplierId,
      supplierInvoiceNumber: 'INV-F1',
      invoiceDate: TODAY,
      dueDate: TODAY,
      vatApplies: false,
      supplierTotal: '10.50',
      receiptIds: [receiptId],
    } as Parameters<SupplierInvoiceService['createInvoice']>[1]);
    const invoiceId = inv['invoiceId'] as string;
    const [invoiceItem] = await pullPurchases();
    expectContract(invoiceItem!);
    expect(invoiceItem).toMatchObject({
      kind: 'purchase_invoice',
      externalId: `supplier_invoice:${invoiceId}`,
    });
    const invoiceBody = (invoiceItem as unknown as Record<string, Record<string, unknown>>)[
      'purchaseInvoice'
    ]!;
    expect(invoiceBody['againstReceipts']).toEqual([`goods_receipt:${receiptId}`]);
    expect(purchasePayloadHash(invoiceBody)).toBe(invoiceItem!.payloadHash);
    await ackPosted(invoiceItem!, 'Purchase Invoice');
    await readBalances({ externalId: `supplier_invoice:${invoiceId}`, amount: '10.50' });

    await payments().createPayment(callerA(), {
      supplierId,
      businessDate: TODAY,
      method: 'bank_transfer',
      amount: '4.00',
      allocations: [{ invoiceId, amount: '4.00' }],
    });
    await returns().createReturn(callerA(), STORE_A_X, {
      receiptId,
      businessDate: TODAY,
      reason: 'damaged',
      lines: [{ receiptLineRef: lineRef, quantity: '1' }],
    });
    // RTV-42: the return waits until the payment of its invoice has its outcome.
    const [paymentItem, ...held] = await pullPurchases();
    expect(held).toHaveLength(0);
    await ackPosted(paymentItem!, 'Payment Entry');
    const items = [paymentItem!, ...(await pullPurchases())];
    expectContract(...items);
    expect(items.map((i) => i.kind)).toEqual(['supplier_payment', 'purchase_return']);
    const payBody = (items[0] as unknown as Record<string, Record<string, unknown>>)[
      'supplierPayment'
    ]!;
    expect(payBody['allocations']).toEqual([
      { invoiceExternalId: `supplier_invoice:${invoiceId}`, amount: '4.00' },
    ]);
    const retBody = (items[1] as unknown as Record<string, Record<string, unknown>>)[
      'purchaseReturn'
    ]!;
    expect(retBody).toMatchObject({
      receiptExternalId: `goods_receipt:${receiptId}`,
      invoiceExternalId: `supplier_invoice:${invoiceId}`,
    });
    for (const item of items) {
      const b = Object.entries(item).find(
        ([k]) => k === 'supplierPayment' || k === 'purchaseReturn',
      )![1] as object;
      expect(purchasePayloadHash(b)).toBe(item.payloadHash);
    }
  });

  const goods = (unitCost: string) => [
    { tenantProductRef: PRODUCT_A_ACTIVE, quantity: '3', stockingUnit: 'each', unitCost },
  ];
  const directInvoice = (supplierId: string, unitCost: string, supplierTotal: string) =>
    ({
      basis: 'direct',
      supplierId,
      supplierInvoiceNumber: `DIR-${unitCost}-${supplierTotal}`,
      invoiceDate: TODAY,
      dueDate: TODAY,
      vatApplies: false,
      supplierTotal,
      storeId: STORE_A_X,
      lines: goods(unitCost),
    }) as Parameters<SupplierInvoiceService['createInvoice']>[1];

  it('offers a direct invoice the contract accepts, at a cost of four decimals', async () => {
    if (skipped()) return;
    await mapErp();
    await setPosting(true);
    const s = await purchasing().createSupplier(callerA(), { name: 'Direct Supplier' });
    await invoices().createInvoice(callerA(), directInvoice(s['supplierId'] as string, '8.3333', '25.000'));
    const [item] = await pullPurchases();
    expectContract(item!);
    expect((item as unknown as Record<string, unknown>)['purchaseInvoice']).toMatchObject({
      basis: 'direct',
      supplierTotal: '25.00',
      warehouseRef: { doctype: 'Warehouse', name: 'RT1691F-Stores X - T' },
      lines: [{ receiptLineRef: null, unitCost: '8.3333' }],
    });
  });

  it('refuses an amount the feed cannot carry exactly while posting is on, and writes nothing', async () => {
    if (skipped()) return;
    await mapErp();
    const s = await purchasing().createSupplier(callerA(), { name: 'Exact Supplier' });
    const supplierId = s['supplierId'] as string;
    const receipt = { supplierId, businessDate: TODAY, lines: goods('8.33333') };
    const refused = { status: 400, code: 'validation_error' };

    await setPosting(true);
    expect(await errorOf(purchasing().createReceipt(callerA(), STORE_A_X, receipt))).toEqual(refused);
    expect(await errorOf(invoices().createInvoice(callerA(), directInvoice(supplierId, '8.33333', '25.00')))).toEqual(refused);
    expect(await errorOf(invoices().createInvoice(callerA(), directInvoice(supplierId, '8.3333', '25.001')))).toEqual(refused);
    for (const table of ['goods_receipts', 'supplier_invoices', 'erpnext_posting_status', 'stock_movements']) {
      const rows = await admin.query(`SELECT 1 FROM ${table} WHERE tenant_id = $1`, [TENANT_A]);
      expect({ table, rows: rows.rowCount }).toEqual({ table, rows: 0 });
    }

    await setPosting(false);
    await purchasing().createReceipt(callerA(), STORE_A_X, receipt);
    await invoices().createInvoice(callerA(), directInvoice(supplierId, '8.33333', '25.001'));
  });

  it('never offers a body that drifted from the stored hash: the row is re-offered under the retry budget', async () => {
    if (skipped()) return;
    await mapErp();
    await setPosting(true);
    const { receiptId } = await postedReceipt();
    await admin.query(
      `UPDATE goods_receipt_lines SET erpnext_item_ref = 'RT1691F-OTHER' WHERE receipt_id = $1`,
      [receiptId],
    );
    expect(await pullPurchases()).toHaveLength(0);
    const row = await admin.query<{ retry_count: number; status: string }>(
      `SELECT retry_count, status FROM erpnext_posting_status WHERE external_id = $1`,
      [`goods_receipt:${receiptId}`],
    );
    expect(row.rows[0]).toEqual({ retry_count: 1, status: 'pending' });
  });

  it('re-offers a purchase row when the purchasing side is not bound, never offering or passing it', async () => {
    if (skipped()) return;
    await mapErp();
    await setPosting(true);
    await postedReceipt();
    const page = await new ErpnextPostingService(env!.app).pullPostings<FeedWorkItem>({
      tenantId: TENANT_A,
      since: null,
      limit: 500,
    });
    expect(page.items.filter((i) => PURCHASE_KINDS.includes(i.kind))).toHaveLength(0);
    expect(
      Number(
        (
          await admin.query(
            `SELECT max(retry_count) AS n FROM erpnext_posting_status WHERE kind = 'purchase_receipt'`,
          )
        ).rows[0].n,
      ),
    ).toBe(1);
  });
});

describe('RTV-79: a refused purchase document is sent again', () => {
  const repair = (workItemRef: string, caller = callerA()) =>
    new ErpnextReconciliationService(env!.app, memberships, purchaseFeedAdapter)
      .repairPosting({ tenantId: caller.tenantId, context: caller.context, actorUserId: caller.userId, workItemRef })
      .then((r) => r.repair.outcome);
  const refuse = (item: FeedWorkItem) =>
    feed().ackOutcome({
      tenantId: TENANT_A,
      workItemRef: item.workItemRef,
      outcome: 'permanently_rejected',
      reason: { category: 'validation', message: 'refused' },
      ...versionOf(item),
    });
  const next = async (): Promise<FeedWorkItem> => {
    const items = await pullPurchases();
    expect(items).toHaveLength(1);
    expectContract(items[0]!);
    return items[0]!;
  };
  const bodyOf = (item: FeedWorkItem, key: string) => (item as unknown as Record<string, Record<string, unknown>>)[key]!;
  const rowOf = async (id: string) => (await admin.query(`SELECT * FROM erpnext_posting_status WHERE id = $1`, [id])).rows[0] as Record<string, unknown>;
  const effectsOf = async (id: string) =>
    (await admin.query<{ state: string }>(`SELECT state FROM inventory_effect_integration WHERE posting_status_id = $1`, [id])).rows.map((r) => r.state);
  const lastReason = async (id: string) =>
    (await admin.query<{ reason: string | null }>(`SELECT metadata->>'reason' AS reason FROM audit_events WHERE target_id = $1 ORDER BY id DESC LIMIT 1`, [id])).rows[0]?.reason;
  const remapItem = (ref: string) => admin.query(`UPDATE erpnext_item_map SET erpnext_item_ref = $1 WHERE erpnext_item_ref LIKE 'RT1691F-%'`, [ref]);
  const start = async (): Promise<void> => {
    await mapErp();
    await setPosting(true);
  };
  const invoiceOf = (supplierId: string, receiptId: string) =>
    invoices().createInvoice(callerA(), {
      basis: 'receipts',
      supplierId,
      supplierInvoiceNumber: 'AGAIN-1',
      invoiceDate: TODAY,
      dueDate: TODAY,
      vatApplies: false,
      supplierTotal: '10.50',
      receiptIds: [receiptId],
    } as Parameters<SupplierInvoiceService['createInvoice']>[1]);

  it('offers a receipt again under the current ERPNext names, each time as a new version, until it posts', async () => {
    if (skipped()) return;
    await start();
    await postedReceipt();
    const first = await next();
    expect(first).toMatchObject({ resolutionVersion: 1 });
    await refuse(first);
    expect(await effectsOf(first.workItemRef)).toEqual(['rejected']);
    expect(await pullPurchases()).toHaveLength(0);

    await remapItem('RT1691F-ITEM-B');
    expect(await repair(first.workItemRef)).toBe('eligible_again');
    expect(await effectsOf(first.workItemRef)).toEqual(['pending']);
    const second = await next();
    expect(second).toMatchObject({ workItemRef: first.workItemRef, externalId: first.externalId, resolutionVersion: 2 });
    const [was, now] = [bodyOf(first, 'purchaseReceipt'), bodyOf(second, 'purchaseReceipt')];
    const lines = (was['lines'] as object[]).map((l) => ({ ...l, erpnextItemRef: { doctype: 'Item', name: 'RT1691F-ITEM-B' } }));
    expect(now).toEqual({ ...was, lines });
    expect(second.payloadHash).toBe(purchasePayloadHash(now));
    expect(await repair(first.workItemRef)).toBe('no_op_echo');

    await refuse(first); // a late outcome of the first offer changes nothing
    expect(await rowOf(first.workItemRef)).toMatchObject({ status: 'pending' });
    await refuse(second);
    expect(await rowOf(first.workItemRef)).toMatchObject({ status: 'permanently_rejected' });
    expect(await repair(first.workItemRef)).toBe('eligible_again');
    const third = await next();
    expect(third).toMatchObject({ resolutionVersion: 3 });
    await ackPosted(third, 'Purchase Receipt');
    expect(await effectsOf(first.workItemRef)).toEqual(['confirmed']);
    expect(await repair(first.workItemRef)).toBe('no_op_echo');
  });

  it('gives the Console the handle to send a refused document again, and only while that is possible', async () => {
    if (skipped()) return;
    await start();
    const { receiptId, supplierId } = await postedReceipt();
    const posting = async () => (await purchasing().getReceipt(callerA(), receiptId))['posting'];
    const first = await next();
    expect(await posting()).not.toHaveProperty('resendRef');
    await refuse(first);
    expect(await posting()).toMatchObject({ status: 'rejected', resendRef: first.workItemRef });
    await repair(first.workItemRef);
    expect(await posting()).not.toHaveProperty('resendRef');
    await ackPosted(first, 'Purchase Receipt'); // an earlier offer: reconciliation
    expect(await posting()).toMatchObject({ status: 'rejected' });
    expect(await posting()).not.toHaveProperty('resendRef');

    await admin.query(`UPDATE erpnext_posting_status SET status = 'posted', document_ref = 'PR-1', rejection_category = NULL, reconciliation_document_ref = NULL WHERE id = $1`, [first.workItemRef]);
    const invoiceId = (await invoiceOf(supplierId, receiptId))['invoiceId'] as string;
    await ackPosted(await next(), 'Purchase Invoice');
    await readBalances({ externalId: `supplier_invoice:${invoiceId}`, amount: '10.50' });
    await payments().createPayment(callerA(), {
      supplierId,
      businessDate: TODAY,
      method: 'bank_transfer',
      amount: '4.00',
      allocations: [{ invoiceId, amount: '4.00' }],
    });
    await refuse(await next());
    const listed = await payments().listPayments(callerA(), { supplierId, pageToken: null, pageSize: null });
    const paid = (listed['items'] as Record<string, unknown>[])[0]!['posting'];
    expect(paid).toMatchObject({ status: 'rejected' });
    expect(paid).not.toHaveProperty('resendRef');
  });

  it('sends a late posting of an earlier offer to reconciliation, never recording it as posted', async () => {
    if (skipped()) return;
    await start();
    await postedReceipt();
    const first = await next();
    await refuse(first);
    await repair(first.workItemRef);
    await ackPosted(first, 'Purchase Receipt');
    expect(await rowOf(first.workItemRef)).toMatchObject({ status: 'permanently_rejected', rejection_category: 'reconciliation_required' });
    expect(await repair(first.workItemRef)).toBe('still_failing');
  });

  it('offers a direct invoice again with the current item and warehouse', async () => {
    if (skipped()) return;
    await start();
    const s = await purchasing().createSupplier(callerA(), { name: 'Direct Again' });
    await invoices().createInvoice(callerA(), {
      basis: 'direct',
      supplierId: s['supplierId'] as string,
      supplierInvoiceNumber: 'AGAIN-D',
      invoiceDate: TODAY,
      dueDate: TODAY,
      vatApplies: false,
      supplierTotal: '10.50',
      storeId: STORE_A_X,
      lines: [{ tenantProductRef: PRODUCT_A_ACTIVE, quantity: '2', stockingUnit: 'each', unitCost: '5.25' }],
    } as Parameters<SupplierInvoiceService['createInvoice']>[1]);
    const first = await next();
    await refuse(first);
    await remapItem('RT1691F-ITEM-B');
    await admin.query(`UPDATE erpnext_warehouse_map SET erpnext_warehouse_ref = 'RT1691F-New - T' WHERE erpnext_warehouse_ref LIKE 'RT1691F-%'`);
    expect(await repair(first.workItemRef)).toBe('eligible_again');
    expect(bodyOf(await next(), 'purchaseInvoice')).toMatchObject({
      warehouseRef: { name: 'RT1691F-New - T' },
      supplierTotal: '10.50',
      lines: [{ erpnextItemRef: { name: 'RT1691F-ITEM-B' }, quantity: '2.0000', unitCost: '5.2500' }],
    });
  });

  it('offers an invoice over receipts and a return again exactly as they were', async () => {
    if (skipped()) return;
    await start();
    const { supplierId, receiptId, lineRef } = await postedReceipt();
    await ackPosted(await next(), 'Purchase Receipt');
    await invoiceOf(supplierId, receiptId);
    const invoice = await next();
    await refuse(invoice);
    await remapItem('RT1691F-ITEM-B');
    expect(await repair(invoice.workItemRef)).toBe('eligible_again');
    const again = await next();
    expect(bodyOf(again, 'purchaseInvoice')).toEqual(bodyOf(invoice, 'purchaseInvoice'));
    await ackPosted(again, 'Purchase Invoice');

    await returns().createReturn(callerA(), STORE_A_X, {
      receiptId,
      businessDate: TODAY,
      reason: 'damaged',
      lines: [{ receiptLineRef: lineRef, quantity: '1' }],
    } as Parameters<ReturnType<typeof returns>['createReturn']>[2]);
    const ret = await next();
    await refuse(ret);
    expect(await repair(ret.workItemRef)).toBe('eligible_again');
    expect(bodyOf(await next(), 'purchaseReturn')).toEqual(bodyOf(ret, 'purchaseReturn'));
    expect(await effectsOf(ret.workItemRef)).toEqual(['pending']);
  });

  it('keeps the old names when only the attempts ran out: ERPNext may already hold the document', async () => {
    if (skipped()) return;
    await start();
    await postedReceipt();
    const first = await next();
    await refuse(first);
    await admin.query(`UPDATE erpnext_posting_status SET rejection_category = 'retry_budget_exhausted' WHERE id = $1`, [first.workItemRef]);
    await remapItem('RT1691F-ITEM-B');
    expect(await repair(first.workItemRef)).toBe('eligible_again');
    expect(bodyOf(await next(), 'purchaseReceipt')).toEqual(bodyOf(first, 'purchaseReceipt'));
  });

  it('refuses, and changes nothing, when the document must not or cannot go out again', async () => {
    if (skipped()) return;
    await start();
    const { receiptId } = await postedReceipt();
    const item = await next();
    await refuse(item);
    const id = item.workItemRef;
    const lineRefs = async () => (await admin.query(`SELECT erpnext_item_ref FROM goods_receipt_lines WHERE receipt_id = $1`, [receiptId])).rows;
    const expectRefused = async (reason: string): Promise<void> => {
      const before = [await rowOf(id), await lineRefs(), await effectsOf(id)];
      expect(await repair(id)).toBe('still_failing');
      expect(await lastReason(id)).toBe(reason);
      expect([await rowOf(id), await lineRefs(), await effectsOf(id)]).toEqual(before);
      expect(await pullPurchases()).toHaveLength(0);
    };

    await setPosting(false);
    await expectRefused('posting_off');
    await setPosting(true);
    await admin.query(`UPDATE erpnext_item_map SET retired_at = now() WHERE erpnext_item_ref LIKE 'RT1691F-%'`);
    await expectRefused('mapping_missing');
    await admin.query(`UPDATE erpnext_item_map SET retired_at = NULL WHERE erpnext_item_ref LIKE 'RT1691F-%'`);
    await admin.query(`UPDATE goods_receipt_lines SET unit_cost = 6 WHERE receipt_id = $1`, [receiptId]);
    await expectRefused('payload_drift');
    await admin.query(`UPDATE goods_receipt_lines SET unit_cost = 5.25 WHERE receipt_id = $1`, [receiptId]);
    await admin.query(`UPDATE erpnext_posting_status SET rejection_category = 'reconciliation_required' WHERE id = $1`, [id]);
    await expectRefused('reconciliation_required');
  });

  it.each(['validation', 'retry_budget_exhausted'])('never sends a payment again (%s): it may have been recorded anew', async (category) => {
    if (skipped()) return;
    await start();
    const { supplierId, receiptId } = await postedReceipt();
    await ackPosted(await next(), 'Purchase Receipt');
    const invoice = await invoiceOf(supplierId, receiptId);
    const invoiceItem = await next();
    await ackPosted(invoiceItem, 'Purchase Invoice');
    await readBalances({ externalId: invoiceItem.externalId, amount: '10.50' });
    await payments().createPayment(callerA(), {
      supplierId,
      businessDate: TODAY,
      method: 'bank_transfer',
      amount: '4.00',
      allocations: [{ invoiceId: invoice['invoiceId'], amount: '4.00' }],
    } as Parameters<SupplierPaymentService['createPayment']>[1]);
    const payment = await next();
    await refuse(payment);
    await admin.query(`UPDATE erpnext_posting_status SET rejection_category = $2 WHERE id = $1`, [payment.workItemRef, category]);
    expect(await repair(payment.workItemRef)).toBe('still_failing');
    expect(await lastReason(payment.workItemRef)).toBe('payment_not_resent');
    expect(await pullPurchases()).toHaveLength(0);
  });

  it('is a 404 outside the store scope, for a document without a store and in another tenant', async () => {
    if (skipped()) return;
    await start();
    const { supplierId, receiptId } = await postedReceipt();
    const receipt = await next();
    const limited = (storeIds: string[]): PurchasingCaller => {
      const c = callerA();
      return { ...c, context: { ...c.context, storeAccess: { kind: 'specific', storeIds } } as unknown as ResolvedContext };
    };
    await expect(repair(receipt.workItemRef, limited([]))).rejects.toBeInstanceOf(RepairNotFoundError);
    await expect(repair(receipt.workItemRef, { ...callerA(), tenantId: TENANT_B })).rejects.toBeInstanceOf(RepairNotFoundError);
    expect(await repair(receipt.workItemRef, limited([STORE_A_X]))).toBe('no_op_echo');
    await ackPosted(receipt, 'Purchase Receipt');
    await invoiceOf(supplierId, receiptId);
    const invoice = await next();
    await expect(repair(invoice.workItemRef, limited([STORE_A_X]))).rejects.toBeInstanceOf(RepairNotFoundError);
  });
});

describe('the purchase posting switch (fails closed)', () => {
  it('refuses to switch on without the purchase kinds, then switches on and audits', async () => {
    if (skipped()) return;
    expect((await activation().getState(callerA())).unmetReadiness.map((u) => u.code)).toEqual([
      'connector_not_seen',
      'connector_version_unlisted',
      'erp_back_dated_role_unverified',
      'supplier_balance_not_read',
    ]);
    await readBalances();
    await connectorEvidence(ALL_KINDS);
    expect(await errorOf(activation().setEnabled(callerA(), true))).toEqual({
      status: 409,
      code: 'purchase_posting_readiness_unmet',
    });
    expect((await activation().getState(callerA())).unmetReadiness.map((u) => u.code)).toEqual([
      'connector_version_unlisted',
    ]);

    await connectorEvidence([...ALL_KINDS, ...PURCHASE_KINDS]);
    const on = await activation().setEnabled(callerA(), true);
    expect(on).toMatchObject({ enabled: true, changedBy: OWNER_A, unmetReadiness: [] });
    const audit = await admin.query<{ action: string }>(
      `SELECT action FROM audit_events WHERE tenant_id = $1 AND action = 'purchasing.posting.update'`,
      [TENANT_A],
    );
    expect(audit.rows).toHaveLength(1);
  });

  it('refuses to switch on over documents recorded while off', async () => {
    if (skipped()) return;
    await readBalances();
    await connectorEvidence([...ALL_KINDS, ...PURCHASE_KINDS]);
    await postedReceipt();
    expect(await errorOf(activation().setEnabled(callerA(), true))).toEqual({
      status: 409,
      code: 'purchase_posting_readiness_unmet',
    });
    expect((await activation().getState(callerA())).unmetReadiness.map((u) => u.code)).toEqual([
      'documents_recorded_unposted',
    ]);
  });

  it('refuses to switch off while a purchase posting is open, and allows it once posted', async () => {
    if (skipped()) return;
    await mapErp();
    await setPosting(true);
    await postedReceipt();
    expect(await errorOf(activation().setEnabled(callerA(), false))).toEqual({
      status: 409,
      code: 'purchase_postings_pending',
    });
    const [item] = await pullPurchases();
    await ackPosted(item!, 'Purchase Receipt');
    expect(await activation().setEnabled(callerA(), false)).toMatchObject({ enabled: false });
  });

  it('is for an owner or tenant_admin only', async () => {
    if (skipped()) return;
    role = 'store_manager';
    expect(await errorOf(activation().getState(callerA()))).toEqual({
      status: 403,
      code: 'forbidden',
    });
    expect(await errorOf(activation().setEnabled(callerA(), true))).toEqual({
      status: 403,
      code: 'forbidden',
    });
  });
});
