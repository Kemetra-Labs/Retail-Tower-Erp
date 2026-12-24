/**
 * RTV-42 — what is owed to a supplier comes from ERPNext, against real Postgres (Testcontainers, every migration, the
 * NOBYPASSRLS `app_test` pool, so the FORCE RLS policies decide). ERPNext itself is played by the test: it acks postings
 * through the real feed service and reports readings through the real supplier balance feed service.
 *
 * What this proves (the acceptance criteria of RTV-42 that belong to Backend-Core):
 *   - a returned invoice shows and accepts only what ERPNext says is owed; two payments at once, or two uses of one
 *     credit at once, cannot both pass; a payment and a return at once are safe;
 *   - an invoice that is updating, blocked by a return, refused or cancelled is not payable, each with its own reason;
 *   - no recent reading: 422 `balance_unavailable` with why, how old and what is under way, and the request it opened
 *     outlives the refused payment;
 *   - a payment ERPNext refused no longer lowers the debt; one that needs reconciliation does until a later reading;
 *   - supplier credit: part, then the rest, never more; a payment without credit keeps the body it always had;
 *   - a return waits on the feed for the payments of its invoice, and is offered again past the cursor after any final
 *     outcome of the last of them;
 *   - with posting off, documents that never went to ERPNext work as before and those that did are refused;
 *   - what ERPNext knows and Retail Tower does not is "other items"; another tenant sees nothing.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import 'reflect-metadata';

import { HttpException } from '@nestjs/common';
import { isCommitOutcomeUnknown, runWithTenantContext } from '@data-pulse-2/db';
import { Pool } from 'pg';

import type { MembershipRepository, ResolvedContext } from '../../src/context';
import { ErpnextPostingService, POSTING_RETRY_BUDGET, type AckOutcomeInput } from '../../src/erp-sync/erpnext-posting/erpnext-posting.service';
import type { FeedWorkItem } from '../../src/erp-sync/erpnext-posting/posting-work-item.projection';
import { ErpnextSupplierBalanceService } from '../../src/erp-sync/erpnext-supplier-balance/erpnext-supplier-balance.service';
import { purchaseFeedAdapter } from '../../src/purchasing/purchase-posting.bodies';
import {
  goodsReceiptExternalId,
  purchasePayloadHash,
  supplierInvoiceExternalId,
  supplierPaymentExternalId,
  supplierReturnExternalId,
} from '../../src/purchasing/purchasing.posting';
import { PurchasingService, type PurchasingCaller } from '../../src/purchasing/purchasing.service';
import { paymentFilterSql } from '../../src/purchasing/supplier-balance.store';
import { SupplierBalanceService } from '../../src/purchasing/supplier-balance.service';
import { SupplierInvoiceService, type CreateInvoiceInput } from '../../src/purchasing/supplier-invoices.service';
import { SupplierPaymentService, type CreatePaymentInput } from '../../src/purchasing/supplier-payments.service';
import { SupplierReturnService } from '../../src/purchasing/supplier-returns.service';
import { startPgEnvOrSkip } from '../_helpers/device-module-app';
import { breakCommitOnce } from '../_helpers/lost-commit';
import { workItemValidator } from '../_helpers/posting-feed-validator';
import { stopPgEnv, type PgTestEnv } from '../_helpers/postgres-container';
import { PRODUCT_A_ACTIVE, STORE_A_X, TENANT_A, TENANT_B, seedCatalogIsolationFixture } from '../catalog/__support__/isolation-harness';

const OWNER_A = '0a000000-0000-7000-8000-000000004211';
const OWNER_B = '0b000000-0000-7000-8000-000000004212';
const TODAY = new Date().toISOString().slice(0, 10);

let env: PgTestEnv | null = null;
let admin: Pool;
let seq = 0;

const skipped = (): boolean => env === null;

function caller(tenantId: string, userId: string): PurchasingCaller {
  const context = { userId, tenantId, storeId: null, isPlatformAdmin: false, source: 'session', storeAccess: { kind: 'all' } };
  return { tenantId, userId, context: context as unknown as ResolvedContext, requestId: null };
}
const callerA = (): PurchasingCaller => caller(TENANT_A, OWNER_A);
const callerB = (): PurchasingCaller => caller(TENANT_B, OWNER_B);

const memberships = { findRoleCodeForUserInTenant: async () => 'owner' } as unknown as MembershipRepository;
const purchasing = (): PurchasingService => new PurchasingService(env!.app, memberships);
const invoices = (): SupplierInvoiceService => new SupplierInvoiceService(env!.app, memberships);
const payments = (): SupplierPaymentService => new SupplierPaymentService(env!.app, memberships);
const returns = (): SupplierReturnService => new SupplierReturnService(env!.app, memberships);
const balances = (): SupplierBalanceService => new SupplierBalanceService(env!.app, memberships);
const readings = (): ErpnextSupplierBalanceService => new ErpnextSupplierBalanceService(env!.app);
const feed = (): ErpnextPostingService => new ErpnextPostingService(env!.app, undefined, purchaseFeedAdapter);

interface Refusal {
  readonly status: number;
  readonly code: string | undefined;
  readonly details?: Record<string, unknown>;
}

async function refusalOf(work: Promise<unknown>): Promise<Refusal> {
  const err = await work.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(err instanceof HttpException)) throw new Error(`expected an HttpException, got ${String(err)}`);
  const body = err.getResponse() as { code?: string; details?: Record<string, unknown> };
  return { status: err.getStatus(), code: body.code, ...(body.details === undefined ? {} : { details: body.details }) };
}

const n = async (sql: string, params: unknown[] = []): Promise<number> =>
  Number(Object.values((await admin.query<Record<string, string>>(sql, params)).rows[0]!)[0]);

async function setPosting(on: boolean): Promise<void> {
  await admin.query(
    `INSERT INTO tenant_purchasing_settings (tenant_id, posting_enabled, posting_changed_at, posting_changed_by)
     VALUES ($1, $2, now(), $3)
     ON CONFLICT (tenant_id) DO UPDATE SET posting_enabled = $2, posting_changed_at = now(), posting_changed_by = $3`,
    [TENANT_A, on, OWNER_A],
  );
}

/** ERPNext's final or passing outcome of a document, through the real feed service. */
async function ack(externalId: string, outcome: AckOutcomeInput['outcome'], category?: string): Promise<void> {
  const row = await admin.query<{ id: string }>(`SELECT id::text AS id FROM erpnext_posting_status WHERE external_id = $1`, [externalId]);
  await feed().ackOutcome({
    tenantId: TENANT_A,
    workItemRef: row.rows[0]!.id,
    outcome,
    ...(outcome === 'posted' ? { documentRef: { doctype: 'Document', name: externalId.slice(-12) } } : {}),
    ...(category === undefined ? {} : { reason: { category } as AckOutcomeInput['reason'] }),
  } as AckOutcomeInput);
}

interface Figures {
  /** external id -> ERPNext's outstanding amount. */
  readonly open?: Readonly<Record<string, string>>;
  readonly cancelled?: readonly string[];
  readonly suppliers?: Readonly<Record<string, string>>;
}

/** Ask for a reading and let ERPNext report `figures`. */
async function read(figures: Figures): Promise<void> {
  await balances().requestReading(callerA());
  const [request] = await readings().pull(TENANT_A);
  const doc = (externalId: string) => ({ sourceSystem: 'retail-tower', externalId, documentName: `DOC-${externalId.slice(-12)}` });
  const result = await readings().report(TENANT_A, request!.requestRef, {
    outcome: 'completed',
    currencyCode: request!.currencyCode,
    readAt: new Date().toISOString(),
    openDocuments: Object.entries(figures.open ?? {}).map(([k, v]) => ({ ...doc(k), outstandingAmount: v })),
    cancelledDocuments: (figures.cancelled ?? []).map(doc),
    suppliers: Object.entries(figures.suppliers ?? {}).map(([supplierRef, ledgerBalance]) => ({ supplierRef, ledgerBalance })),
  });
  expect(result.view.applied).toBe(true);
}

/** Make the reading in use older. */
const age = (minutes: number): Promise<unknown> =>
  admin.query(
    `UPDATE erpnext_supplier_balance_requests
        SET requested_at = requested_at - make_interval(mins => $1), expires_at = expires_at - make_interval(mins => $1)`,
    [minutes],
  );

async function newSupplier(who = callerA()): Promise<string> {
  seq += 1;
  return (await purchasing().createSupplier(who, { name: `Supplier B${seq}`, taxRegistrationNumber: '987654321' }))['supplierId'] as string;
}

interface Bill {
  readonly supplierId: string;
  readonly receiptId: string;
  readonly lineRef: string;
  readonly invoiceId: string;
  /** Its key in ERPNext. */
  readonly key: string;
}

/** A receipt of 6 x 19.95 and its invoice of 119.70; with posting on, both posted in ERPNext. */
async function bill(on: boolean, supplierId?: string): Promise<Bill> {
  const supplier = supplierId ?? (await newSupplier());
  const receipt = await purchasing().createReceipt(callerA(), STORE_A_X, {
    supplierId: supplier,
    businessDate: TODAY,
    lines: [{ tenantProductRef: PRODUCT_A_ACTIVE, quantity: '6', stockingUnit: 'each', unitCost: '19.95' }],
  });
  const receiptId = receipt['receiptId'] as string;
  if (on) await ack(goodsReceiptExternalId(receiptId), 'posted');
  const invoice = await invoices().createInvoice(callerA(), invoiceOf(supplier, receiptId));
  const invoiceId = invoice['invoiceId'] as string;
  if (on) await ack(supplierInvoiceExternalId(invoiceId), 'posted');
  return {
    supplierId: supplier,
    receiptId,
    lineRef: (receipt['lines'] as { lineRef: string }[])[0]!.lineRef,
    invoiceId,
    key: supplierInvoiceExternalId(invoiceId),
  };
}

function invoiceOf(supplierId: string, receiptId: string): CreateInvoiceInput {
  seq += 1;
  return {
    basis: 'receipts',
    supplierId,
    supplierInvoiceNumber: `B-${seq}`,
    invoiceDate: TODAY,
    dueDate: TODAY,
    vatApplies: false,
    supplierTotal: '119.70',
    receiptIds: [receiptId],
  } as CreateInvoiceInput;
}

const pay = (b: Bill, amount: string, credits?: CreatePaymentInput['credits'], allocated = amount): Promise<Record<string, unknown>> =>
  payments().createPayment(callerA(), {
    supplierId: b.supplierId,
    businessDate: TODAY,
    method: 'bank_transfer',
    amount,
    allocations: [{ invoiceId: b.invoiceId, amount: allocated }],
    ...(credits === undefined ? {} : { credits }),
  });

const giveBack = async (b: Bill, quantity = '1'): Promise<string> =>
  (
    await returns().createReturn(callerA(), STORE_A_X, {
      receiptId: b.receiptId,
      businessDate: TODAY,
      reason: 'damaged',
      lines: [{ receiptLineRef: b.lineRef, quantity }],
    })
  )['returnId'] as string;

const invoiceNow = (b: Bill): Promise<Record<string, unknown>> => invoices().getInvoice(callerA(), b.invoiceId);

async function pull(since: bigint | null = null): Promise<{ keys: string[]; items: readonly FeedWorkItem[]; cursor: bigint | null }> {
  const page = await feed().pullPostings<FeedWorkItem>({ tenantId: TENANT_A, since, limit: 500 });
  return { keys: page.items.map((i) => i.externalId), items: page.items, cursor: page.cursor === null ? since : BigInt(page.cursor) };
}

beforeAll(async () => {
  env = await startPgEnvOrSkip('RTV-42 supplier balances');
  if (env === null) return;
  admin = new Pool({ connectionString: env.adminUri });
  await seedCatalogIsolationFixture(env);
  await admin.query(
    `INSERT INTO users (id, email, password_hash) VALUES ($1, 'rtv42-a@fixture.invalid', NULL), ($2, 'rtv42-b@fixture.invalid', NULL)
     ON CONFLICT DO NOTHING`,
    [OWNER_A, OWNER_B],
  );
  await admin.query(
    `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
     VALUES (gen_random_uuid(), $1, $2, 'RTV42-ITEM-A', 'confirmed', 'manual', $3, now())`,
    [TENANT_A, PRODUCT_A_ACTIVE, OWNER_A],
  );
  await admin.query(
    `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref)
     VALUES (gen_random_uuid(), $1, $2, 'stock', 'RTV42-Stores X - T')`,
    [TENANT_A, STORE_A_X],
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
    `DELETE FROM erpnext_supplier_balance_totals`,
    `DELETE FROM erpnext_supplier_balance_requests`,
    `DELETE FROM erpnext_posting_waits`,
    `DELETE FROM supplier_payment_credits`,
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
    `DELETE FROM tenant_purchasing_settings`,
  ]) {
    await admin.query(sql);
  }
});

describe('RTV-42 what is owed on an invoice', () => {
  it("follows ERPNext's figure after a return, and a payment above it is refused", async () => {
    if (skipped()) return;
    await setPosting(true);
    const b = await bill(true);
    const returnId = await giveBack(b);
    await ack(supplierReturnExternalId(returnId), 'posted');
    await read({ open: { [b.key]: '99.75' }, suppliers: { [b.supplierId]: '99.75' } });
    expect(await invoiceNow(b)).toMatchObject({
      outstandingAmount: '99.750000',
      paidAmount: '0.000000',
      payment: 'partly_paid',
      balance: { state: 'owed', owedAmount: '99.750000', availableAmount: '99.750000', creditAmount: '0.000000', blockingReturns: [] },
    });
    expect(await refusalOf(pay(b, '119.70'))).toEqual({ status: 422, code: 'over_allocated', details: { invoiceIds: [b.invoiceId] } });
    await pay(b, '99.75');
    // Nothing is left until ERPNext has settled the payment, although its figure has not moved yet.
    expect(await invoiceNow(b)).toMatchObject({ outstandingAmount: '0.000000', balance: { owedAmount: '99.750000', availableAmount: '0.000000' } });
    // ERPNext holds the debt, so Backend-Core keeps no paid total of its own.
    expect(await n(`SELECT paid_amount FROM supplier_invoices WHERE id = $1`, [b.invoiceId])).toBe(0);
  });

  it('a payment counts until a reading requested after its outcome holds it', async () => {
    if (skipped()) return;
    await setPosting(true);
    const b = await bill(true);
    await read({ open: { [b.key]: '119.70' } });
    const first = (await pay(b, '100'))['paymentId'] as string;
    await ack(supplierPaymentExternalId(first), 'posted');
    // The figure in use is older than the payment's outcome: it may or may not hold the payment, so it counts.
    expect(await refusalOf(pay(b, '19.71'))).toMatchObject({ code: 'over_allocated' });
    await read({ open: { [b.key]: '19.70' } });
    expect(await invoiceNow(b)).toMatchObject({ balance: { owedAmount: '19.700000', availableAmount: '19.700000' }, payment: 'partly_paid' });
    const last = (await pay(b, '19.70'))['paymentId'] as string;
    await ack(supplierPaymentExternalId(last), 'posted');
    await read({});
    expect(await invoiceNow(b)).toMatchObject({ payment: 'paid', balance: { state: 'nothing_owed', owedAmount: '0.000000' } });
    expect(await refusalOf(pay(b, '1'))).toMatchObject({ code: 'invoice_not_payable' });
  });

  it('two payments at once cannot both take the same debt', async () => {
    if (skipped()) return;
    await setPosting(true);
    const b = await bill(true);
    await read({ open: { [b.key]: '119.70' } });
    const results = await Promise.allSettled([pay(b, '100'), pay(b, '100'), pay(b, '100')]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected', 'rejected']);
    expect(await n(`SELECT count(*) FROM supplier_payments`)).toBe(1);
  });

  it('is updating while it is on its way or newer than the reading, and refused, cancelled or unread otherwise', async () => {
    if (skipped()) return;
    await setPosting(true);
    const supplierId = await newSupplier();
    const receipt = await purchasing().createReceipt(callerA(), STORE_A_X, {
      supplierId,
      businessDate: TODAY,
      lines: [{ tenantProductRef: PRODUCT_A_ACTIVE, quantity: '6', stockingUnit: 'each', unitCost: '19.95' }],
    });
    const receiptId = receipt['receiptId'] as string;
    await ack(goodsReceiptExternalId(receiptId), 'posted');
    const invoiceId = (await invoices().createInvoice(callerA(), invoiceOf(supplierId, receiptId)))['invoiceId'] as string;
    const key = supplierInvoiceExternalId(invoiceId);
    const b: Bill = { supplierId, receiptId, lineRef: '', invoiceId, key };
    const state = async (): Promise<unknown> => ((await invoiceNow(b))['balance'] as { state: string }).state;

    expect(await state()).toBe('updating');
    expect(await refusalOf(pay(b, '1'))).toEqual({ status: 422, code: 'invoice_updating', details: { invoiceIds: [invoiceId] } });
    await ack(key, 'posted');
    expect(await state()).toBe('not_read');
    await read({ cancelled: [key] });
    expect(await state()).toBe('cancelled');
    expect(await invoiceNow(b)).toMatchObject({ payment: 'unpaid', outstandingAmount: '0.000000', balance: { owedAmount: null } });
    expect(await refusalOf(pay(b, '1'))).toMatchObject({ code: 'invoice_not_payable' });

    const later = await bill(true, supplierId);
    expect((await invoiceNow(later))['balance']).toMatchObject({ state: 'updating', owedAmount: null, availableAmount: null });
    expect(await refusalOf(pay(later, '1'))).toMatchObject({ code: 'invoice_updating' });

    const refused = await purchasing().createReceipt(callerA(), STORE_A_X, {
      supplierId,
      businessDate: TODAY,
      lines: [{ tenantProductRef: PRODUCT_A_ACTIVE, quantity: '6', stockingUnit: 'each', unitCost: '19.95' }],
    });
    await ack(goodsReceiptExternalId(refused['receiptId'] as string), 'posted');
    const refusedId = (await invoices().createInvoice(callerA(), invoiceOf(supplierId, refused['receiptId'] as string)))['invoiceId'] as string;
    await ack(supplierInvoiceExternalId(refusedId), 'permanently_rejected', 'validation_failed');
    const r: Bill = { ...b, invoiceId: refusedId, key: supplierInvoiceExternalId(refusedId) };
    expect((await invoiceNow(r))['balance']).toMatchObject({ state: 'refused', owedAmount: null });
    expect(await refusalOf(pay(r, '1'))).toMatchObject({ code: 'invoice_not_payable' });
  });

  it('a return that ERPNext has not confirmed blocks its invoice and is named', async () => {
    if (skipped()) return;
    await setPosting(true);
    const b = await bill(true);
    await read({ open: { [b.key]: '119.70' } });
    const returnId = await giveBack(b);
    const blocked = (postingStatus: string) => ({
      status: 422,
      code: 'invoice_blocked_by_return',
      details: { invoiceIds: [b.invoiceId], returns: [{ returnId, storeId: STORE_A_X, businessDate: TODAY, postingStatus }] },
    });
    expect(await refusalOf(pay(b, '1'))).toEqual(blocked('pending'));
    expect(await invoiceNow(b)).toMatchObject({ balance: { owedAmount: '119.700000', availableAmount: '0.000000' } });
    await ack(supplierReturnExternalId(returnId), 'posted');
    // Posted, but the figure is still the old one.
    expect(await refusalOf(pay(b, '1'))).toEqual(blocked('posted'));
    await read({ open: { [b.key]: '99.75' } });
    await pay(b, '99.75');

    const other = await bill(true);
    const refusedReturn = await giveBack(other);
    await ack(supplierReturnExternalId(refusedReturn), 'permanently_rejected', 'validation_failed');
    await read({ open: { [other.key]: '119.70' } });
    expect(await refusalOf(pay(other, '1'))).toMatchObject({
      code: 'invoice_blocked_by_return',
      details: { returns: [{ returnId: refusedReturn, postingStatus: 'rejected' }] },
    });
  });

  it('a payment and a return at once are safe in either order', async () => {
    if (skipped()) return;
    await setPosting(true);
    for (let i = 0; i < 4; i += 1) {
      const b = await bill(true);
      await read({ open: { [b.key]: '119.70' } });
      const [paid, returned] = await Promise.allSettled([pay(b, '119.70'), giveBack(b)]);
      expect(returned.status).toBe('fulfilled');
      const held = await n(
        `SELECT count(*) FROM erpnext_posting_waits w JOIN supplier_returns r ON r.posting_status_id = w.intent_id WHERE r.receipt_id = $1`,
        [b.receiptId],
      );
      // The payment came first: the return waits for it. The return came first: the payment is refused.
      expect(held).toBe(paid.status === 'fulfilled' ? 1 : 0);
      if (paid.status === 'rejected') expect((paid.reason as HttpException).getResponse()).toMatchObject({ code: 'invoice_blocked_by_return' });
    }
  });

  it('a refused payment no longer lowers the debt; one that needs reconciliation does until a later reading', async () => {
    if (skipped()) return;
    await setPosting(true);
    const b = await bill(true);
    await read({ open: { [b.key]: '119.70' } });
    const refused = (await pay(b, '119.70'))['paymentId'] as string;
    await ack(supplierPaymentExternalId(refused), 'permanently_rejected', 'validation_failed');
    expect(await invoiceNow(b)).toMatchObject({
      paidAmount: '0.000000',
      balance: { availableAmount: '119.700000', paidNotInErpnextAmount: '119.700000' },
    });
    const unsure = (await pay(b, '119.70'))['paymentId'] as string;
    await ack(supplierPaymentExternalId(unsure), 'reconciliation_required', 'reconciliation_required');
    expect(await invoiceNow(b)).toMatchObject({ balance: { owedAmount: '119.700000', availableAmount: '0.000000' } });
    expect(await refusalOf(pay(b, '1'))).toMatchObject({ code: 'over_allocated' });
    await read({ open: { [b.key]: '119.70' } });
    expect(await invoiceNow(b)).toMatchObject({ balance: { availableAmount: '119.700000', paidNotInErpnextAmount: '239.400000' } });
  });

  it('a payment whose attempts ran out may be in ERPNext, so it counts until a later reading', async () => {
    if (skipped()) return;
    await setPosting(true);
    const b = await bill(true);
    await read({ open: { [b.key]: '119.70' } });
    const key = supplierPaymentExternalId((await pay(b, '119.70'))['paymentId'] as string);
    for (let i = 0; i <= POSTING_RETRY_BUDGET; i += 1) await ack(key, 'failed_transient', 'upstream_unavailable');
    expect(await n(`SELECT count(*) FROM erpnext_posting_status WHERE rejection_category = 'retry_budget_exhausted'`)).toBe(1);
    expect(await invoiceNow(b)).toMatchObject({ balance: { availableAmount: '0.000000', paidNotInErpnextAmount: '0.000000' } });
    expect(await refusalOf(pay(b, '1'))).toMatchObject({ code: 'over_allocated' });
    await read({ open: { [b.key]: '119.70' } });
    expect(await invoiceNow(b)).toMatchObject({ balance: { availableAmount: '119.700000', paidNotInErpnextAmount: '119.700000' } });
  });

  it('the list filter uses the same payment state', async () => {
    if (skipped()) return;
    await setPosting(true);
    const supplierId = await newSupplier();
    const open = await bill(true, supplierId);
    const settled = await bill(true, supplierId);
    await read({ open: { [open.key]: '119.70' } });
    const ids = async (payment: 'unpaid' | 'partly_paid' | 'paid'): Promise<unknown[]> =>
      ((await invoices().listInvoices(callerA(), { supplierId, payment, pageToken: null, pageSize: null }))['items'] as Record<string, unknown>[]).map(
        (i) => i['invoiceId'],
      );
    expect([await ids('unpaid'), await ids('partly_paid'), await ids('paid')]).toEqual([[open.invoiceId], [], [settled.invoiceId]]);
  });
});

describe('RTV-42 no recent reading', () => {
  it('refuses with the reason, the last reading and the request it opened, which stays', async () => {
    if (skipped()) return;
    await setPosting(true);
    const b = await bill(true);
    expect(await refusalOf(pay(b, '10'))).toEqual({
      status: 422,
      code: 'balance_unavailable',
      details: { reason: 'never_read', lastReadingAt: null, readingRequested: true },
    });
    expect(await n(`SELECT count(*) FROM supplier_payments`)).toBe(0);
    expect(await n(`SELECT count(*) FROM erpnext_supplier_balance_requests WHERE status = 'open'`)).toBe(1);
    // Asked again while it is awaited: the same request.
    expect(await refusalOf(pay(b, '10'))).toMatchObject({ details: { reason: 'reading_in_progress', readingRequested: true } });
    expect(await n(`SELECT count(*) FROM erpnext_supplier_balance_requests`)).toBe(1);
  });

  it('a lost answer to the request for a reading does not read as a payment that may be recorded (RTV-76)', async () => {
    if (skipped()) return;
    await setPosting(true);
    const b = await bill(true);
    const commit = breakCommitOnce('lose', 'INSERT INTO erpnext_supplier_balance_requests');
    let error: unknown;
    try {
      error = await pay(b, '10').catch((err: unknown) => err);
    } finally {
      commit.restore();
    }
    expect(commit.broken()).toBe(1);
    expect(error).toBeInstanceOf(Error);
    expect(isCommitOutcomeUnknown(error)).toBe(false);
    expect(await n(`SELECT count(*) FROM supplier_payments`)).toBe(0);
    // The same payment again gets the refusal it should have had.
    expect(await refusalOf(pay(b, '10'))).toMatchObject({ status: 422, code: 'balance_unavailable' });
  });

  it('says too old, offline, too many rows or read failed, and pays again after a new reading', async () => {
    if (skipped()) return;
    await setPosting(true);
    const b = await bill(true);
    await read({ open: { [b.key]: '119.70' } });
    await age(16);
    const old = await refusalOf(pay(b, '10'));
    expect(old).toMatchObject({ code: 'balance_unavailable', details: { reason: 'too_old', readingRequested: true } });
    expect(old.details!['lastReadingAt']).toEqual(expect.any(String));

    // Nobody answered in five minutes.
    await age(6);
    expect(await refusalOf(pay(b, '10'))).toMatchObject({ details: { reason: 'connector_offline', readingRequested: true } });

    for (const failureCode of ['result_too_large', 'read_failed'] as const) {
      await balances().requestReading(callerA());
      const [request] = await readings().pull(TENANT_A);
      await readings().report(TENANT_A, request!.requestRef, { outcome: 'failed', failureCode, observedAt: new Date().toISOString() });
      expect(await refusalOf(pay(b, '10'))).toMatchObject({ details: { reason: failureCode } });
    }
    await read({ open: { [b.key]: '119.70' } });
    expect(await balances().getReading(callerA())).toMatchObject({ usable: true, problem: null, requestedAt: null });
    await pay(b, '10');
  });
});

describe('RTV-42 supplier credit', () => {
  it('uses part of a credit, then the rest, and never more', async () => {
    if (skipped()) return;
    await setPosting(true);
    const supplierId = await newSupplier();
    const settled = await bill(true, supplierId);
    const returnId = await giveBack(settled, '2');
    await ack(supplierReturnExternalId(returnId), 'posted');
    const b = await bill(true, supplierId);
    const credit = supplierReturnExternalId(returnId);
    await read({ open: { [b.key]: '119.70', [credit]: '-39.90' }, suppliers: { [supplierId]: '79.80' } });
    expect(await balances().getBalance(callerA(), supplierId)).toMatchObject({
      reading: { usable: true },
      erpnext: { balance: '79.800000', otherItemsAmount: '0.000000' },
      credits: [{ returnId, businessDate: TODAY, availableAmount: '39.900000' }],
    });
    expect((await invoiceNow(settled))['balance']).toMatchObject({ state: 'nothing_owed', creditAmount: '39.900000' });

    const first = await pay(b, '20', [{ returnId, amount: '19.95' }], '39.95');
    expect(first).toMatchObject({ amount: '20.000000', credits: [{ returnId, amount: '19.950000' }] });
    // Used at once, although ERPNext has not settled the payment.
    expect(await balances().getBalance(callerA(), supplierId)).toMatchObject({ credits: [{ returnId, availableAmount: '19.950000' }] });
    expect(await refusalOf(pay(b, '1', [{ returnId, amount: '19.96' }], '20.96'))).toEqual({
      status: 422,
      code: 'credit_not_available',
      details: { returns: [{ returnId, storeId: STORE_A_X, businessDate: TODAY, postingStatus: 'posted' }] },
    });

    const { items } = await pull();
    const item = items.find((i) => i.externalId === supplierPaymentExternalId(first['paymentId'] as string))!;
    const body = (item as unknown as { supplierPayment: Record<string, unknown> }).supplierPayment;
    expect(body['credits']).toEqual([{ returnExternalId: credit, amount: '19.95' }]);
    expect(body).toMatchObject({ amount: '20.00', allocations: [{ amount: '39.95' }] });
    // What the Connector is offered is what the contract allows.
    const validate = workItemValidator();
    validate(item);
    expect(validate.errors ?? []).toEqual([]);
    expect(purchasePayloadHash(body)).toBe(item.payloadHash);

    await ack(supplierPaymentExternalId(first['paymentId'] as string), 'posted');
    await read({ open: { [b.key]: '79.75', [credit]: '-19.95' }, suppliers: { [supplierId]: '59.80' } });
    // Two uses of the last of it at once: one passes.
    const rest = await Promise.allSettled([1, 2].map(() => pay(b, '1', [{ returnId, amount: '19.95' }], '20.95')));
    expect(rest.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await balances().getBalance(callerA(), supplierId)).toMatchObject({ credits: [] });
  });

  it("refuses a sum that does not add up, a return named twice and another supplier's credit; no credit leaves no key", async () => {
    if (skipped()) return;
    await setPosting(true);
    const settled = await bill(true);
    const returnId = await giveBack(settled);
    await ack(supplierReturnExternalId(returnId), 'posted');
    const b = await bill(true);
    await read({ open: { [b.key]: '119.70', [supplierReturnExternalId(returnId)]: '-19.95' } });
    expect(await refusalOf(pay(b, '10', [{ returnId, amount: '5' }], '10'))).toMatchObject({ status: 400, code: 'validation_error' });
    // ERPNext would round these, and they would no longer add up.
    expect(await refusalOf(pay(b, '10.005'))).toMatchObject({ status: 400, code: 'validation_error' });
    expect(await refusalOf(pay(b, '10', [{ returnId, amount: '5.001' }], '15.001'))).toMatchObject({ status: 400, code: 'validation_error' });
    expect(
      await refusalOf(
        pay(
          b,
          '10',
          [
            { returnId, amount: '5' },
            { returnId, amount: '5' },
          ],
          '20',
        ),
      ),
    ).toMatchObject({ status: 400, code: 'validation_error' });
    expect(await refusalOf(pay(b, '10', [{ returnId, amount: '5' }], '15'))).toEqual({
      status: 422,
      code: 'credit_not_available',
      details: { returns: [] },
    });
    const plain = await pay(b, '10');
    expect(plain).not.toHaveProperty('credits');
    const item = (await pull()).items.find((i) => i.externalId === supplierPaymentExternalId(plain['paymentId'] as string))!;
    expect((item as unknown as { supplierPayment: object }).supplierPayment).not.toHaveProperty('credits');
  });
});

describe('RTV-42 a return waits for the payments of its invoice', () => {
  const finals: readonly (readonly [string, (key: string) => Promise<void>])[] = [
    ['posted', (key) => ack(key, 'posted')],
    ['refused', (key) => ack(key, 'permanently_rejected', 'validation_failed')],
    ['in need of reconciliation', (key) => ack(key, 'reconciliation_required', 'reconciliation_required')],
    [
      'out of retries',
      async (key) => {
        for (let i = 0; i <= POSTING_RETRY_BUDGET; i += 1) await ack(key, 'failed_transient', 'upstream_unavailable');
      },
    ],
  ];

  it.each(finals)('and is offered past the cursor once the payment is %s', async (_label, settle) => {
    if (skipped()) return;
    await setPosting(true);
    const b = await bill(true);
    await read({ open: { [b.key]: '119.70' } });
    const paymentKey = supplierPaymentExternalId((await pay(b, '50'))['paymentId'] as string);
    const returnKey = supplierReturnExternalId(await giveBack(b));
    // A later document moves the Connector's cursor past the held return.
    const later = await newSupplier();
    const receipt = await purchasing().createReceipt(callerA(), STORE_A_X, {
      supplierId: later,
      businessDate: TODAY,
      lines: [{ tenantProductRef: PRODUCT_A_ACTIVE, quantity: '1', stockingUnit: 'each', unitCost: '1' }],
    });
    const first = await pull();
    expect(first.keys).toEqual([paymentKey, goodsReceiptExternalId(receipt['receiptId'] as string)]);
    await settle(paymentKey);
    expect((await pull(first.cursor)).keys).toEqual([returnKey]);
  });

  it('and is offered once Backend-Core itself gives up on a payment it cannot build', async () => {
    if (skipped()) return;
    await setPosting(true);
    const b = await bill(true);
    await read({ open: { [b.key]: '119.70' } });
    const paymentId = (await pay(b, '50'))['paymentId'] as string;
    const returnKey = supplierReturnExternalId(await giveBack(b));
    // The frozen row drifted from its hash, so every pull fails to build it.
    await admin.query(`UPDATE supplier_payments SET reference = 'drifted' WHERE id = $1`, [paymentId]);
    for (let i = 0; i <= POSTING_RETRY_BUDGET; i += 1) expect((await pull()).keys).toEqual([]);
    expect((await pull()).keys).toEqual([returnKey]);
  });

  it('waits for every one of them, and not for one that already has its outcome', async () => {
    if (skipped()) return;
    await setPosting(true);
    const b = await bill(true);
    await read({ open: { [b.key]: '119.70' } });
    const keys = [];
    for (const amount of ['10', '20', '30']) keys.push(supplierPaymentExternalId((await pay(b, amount))['paymentId'] as string));
    await ack(keys[0]!, 'posted');
    const returnKey = supplierReturnExternalId(await giveBack(b));
    expect(await n(`SELECT count(*) FROM erpnext_posting_waits`)).toBe(2);
    await ack(keys[1]!, 'posted');
    expect((await pull()).keys).toEqual([keys[2]]);
    await ack(keys[2]!, 'posted');
    expect((await pull()).keys).toEqual([returnKey]);
  });
});

describe('RTV-42 purchase posting off', () => {
  it('a document that never went to ERPNext is paid as before, less its returns', async () => {
    if (skipped()) return;
    const b = await bill(false);
    expect(await invoiceNow(b)).toMatchObject({ balance: { state: 'before_books_start', owedAmount: '119.700000', availableAmount: '119.700000' } });
    await giveBack(b);
    expect(await invoiceNow(b)).toMatchObject({ outstandingAmount: '99.750000', payment: 'partly_paid' });
    expect(await refusalOf(pay(b, '99.76'))).toMatchObject({ code: 'over_allocated' });
    await pay(b, '99.75');
    expect(await invoiceNow(b)).toMatchObject({ outstandingAmount: '0.000000', payment: 'paid', paidAmount: '99.750000' });
    expect(await n(`SELECT paid_amount FROM supplier_invoices WHERE id = $1`, [b.invoiceId])).toBe(99.75);
    await giveBack(b);
    expect(await invoiceNow(b)).toMatchObject({ balance: { owedAmount: '0.000000', creditAmount: '19.950000' } });
    expect(await balances().getBalance(callerA(), b.supplierId)).toMatchObject({
      erpnext: null,
      credits: [],
      beforeBooksStart: { owedAmount: '0.000000', creditAmount: '19.950000', notCalculatedCount: 0 },
    });
    expect(await n(`SELECT count(*) FROM erpnext_supplier_balance_requests`)).toBe(0);
  });

  it('once posting is on it is history only', async () => {
    if (skipped()) return;
    const b = await bill(false);
    await setPosting(true);
    expect(await invoiceNow(b)).toMatchObject({ balance: { state: 'before_books_start', owedAmount: '119.700000', availableAmount: '0.000000' } });
    expect(await refusalOf(pay(b, '1'))).toMatchObject({ code: 'invoice_not_payable' });
  });

  it('a VAT invoice from before the books is not calculated', async () => {
    if (skipped()) return;
    const b = await bill(false);
    await admin.query(`UPDATE supplier_invoices SET vat_applies = true, net_amount = 105, vat_amount = 14.70 WHERE id = $1`, [b.invoiceId]);
    expect(await invoiceNow(b)).toMatchObject({ balance: { state: 'before_books_start', owedAmount: null, availableAmount: null } });
    expect(await refusalOf(pay(b, '1'))).toMatchObject({ code: 'invoice_not_payable' });
    expect(await balances().getBalance(callerA(), b.supplierId)).toMatchObject({ beforeBooksStart: { owedAmount: '0.000000', notCalculatedCount: 1 } });
  });

  it('a payment, return or invoice on a document that is in ERPNext is refused', async () => {
    if (skipped()) return;
    await setPosting(true);
    const b = await bill(true);
    await read({ open: { [b.key]: '119.70' } });
    const receipt = await purchasing().createReceipt(callerA(), STORE_A_X, {
      supplierId: b.supplierId,
      businessDate: TODAY,
      lines: [{ tenantProductRef: PRODUCT_A_ACTIVE, quantity: '6', stockingUnit: 'each', unitCost: '19.95' }],
    });
    await ack(goodsReceiptExternalId(receipt['receiptId'] as string), 'posted');
    await setPosting(false);
    expect(await refusalOf(pay(b, '1'))).toMatchObject({ status: 422, code: 'posting_off' });
    expect(await refusalOf(giveBack(b))).toMatchObject({ status: 422, code: 'posting_off' });
    expect(await refusalOf(invoices().createInvoice(callerA(), invoiceOf(b.supplierId, receipt['receiptId'] as string)))).toMatchObject({
      status: 422,
      code: 'posting_off',
    });
  });
});

describe('RTV-42 many documents', () => {
  it('finds the documents and returns of an invoice by index, as the app role under row security', async () => {
    if (skipped()) return;
    const supplierId = await newSupplier();
    await admin.query(
      `INSERT INTO supplier_invoices (id, tenant_id, supplier_id, supplier_name, basis, supplier_invoice_number, invoice_date, due_date,
                                      currency_code, vat_applies, net_amount, supplier_total, created_by)
       SELECT gen_random_uuid(), $1, $2, 'S', 'receipts', 'M-' || g, current_date, current_date, 'EGP', false, 10, 10, $3
         FROM generate_series(1, 3000) g`,
      [TENANT_A, supplierId, OWNER_A],
    );
    await balances().requestReading(callerA());
    await admin.query(
      `INSERT INTO erpnext_supplier_balance_documents
         (tenant_id, request_id, document_name, source_system, document_kind, document_id, cancelled, outstanding_amount)
       SELECT i.tenant_id, r.id, i.supplier_invoice_number, 'retail-tower', 'supplier_invoice', i.id, false, 10
         FROM supplier_invoices i, erpnext_supplier_balance_requests r`,
    );
    await admin.query(`ANALYZE supplier_invoices, erpnext_supplier_balance_documents, supplier_returns, goods_receipts`);
    const plan = await runWithTenantContext(env!.app, { tenantId: TENANT_A, isPlatformAdmin: false }, async (client) => {
      await client.query(`SET LOCAL enable_seqscan = off`);
      return client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN SELECT id FROM supplier_invoices WHERE ${paymentFilterSql('supplier_invoices', '$1')}`,
        ['unpaid'],
      );
    });
    const text = plan.rows.map((r) => r['QUERY PLAN']).join('\n');
    // The UUID is in the index condition, not only in a filter over the whole reading.
    expect(text).toMatch(/Index Cond: .*document_id = /);
    expect(text).toMatch(/Index Cond: .*invoice_id = /);
    expect(text).not.toMatch(/Seq Scan on supplier_returns/);
    const started = Date.now();
    const page = await invoices().listInvoices(callerA(), { supplierId, payment: 'paid', pageToken: null, pageSize: 50 });
    expect(page['items']).toEqual([]);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe('RTV-42 the supplier and other tenants', () => {
  it('what ERPNext holds and Retail Tower does not is other items; another tenant sees none of it', async () => {
    if (skipped()) return;
    await setPosting(true);
    const b = await bill(true);
    await read({ open: { [b.key]: '119.70' }, suppliers: { [b.supplierId]: '500.00' } });
    expect(await balances().getBalance(callerA(), b.supplierId)).toMatchObject({
      supplierId: b.supplierId,
      erpnext: { balance: '500.000000', otherItemsAmount: '380.300000' },
    });
    expect(await refusalOf(balances().getBalance(callerB(), b.supplierId))).toMatchObject({ status: 404 });
    expect(await balances().getReading(callerB())).toEqual({ usable: false, readingAt: null, problem: 'never_read', requestedAt: null });
    const own = await newSupplier(callerB());
    expect(await balances().getBalance(callerB(), own)).toMatchObject({ erpnext: null, credits: [] });
  });
});
