/**
 * RT-1691 (W10 I-10b): the SQL of supplier invoices and supplier payments (migration 0154), on the caller's client and
 * tenant context. Nothing here opens a transaction; RLS scopes every statement to the caller's tenant.
 */
import type { PoolClient } from 'pg';

import type { SupplierRow } from './purchasing.store';
import { paymentFilterSql, type InvoicePayment } from './supplier-balance.store';

type Q = Pick<PoolClient, 'query'>;

const STAMP = (col: string): string => `to_char((${col}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Whether `date` is after the latest calendar date anywhere (UTC+14): the check of a document without a store. */
export async function isFutureAnywhere(client: Q, date: string): Promise<boolean> {
  const r = await client.query<{ future: boolean }>(`SELECT $1::date > (now() AT TIME ZONE 'Etc/GMT-14')::date AS future`, [date]);
  return r.rows[0]?.future === true;
}

// ---- supplier invoices ---------------------------------------------------------------------------------------------

export interface InvoiceRow {
  readonly id: string;
  readonly basis: 'receipts' | 'direct';
  readonly supplier_id: string;
  readonly supplier_name: string;
  readonly supplier_tax_registration_number: string | null;
  readonly supplier_invoice_number: string;
  readonly invoice_date: string;
  readonly due_date: string;
  readonly recorded_at: string;
  readonly store_id: string | null;
  readonly currency_code: string;
  readonly vat_applies: boolean;
  readonly net_amount: string;
  readonly vat_amount: string | null;
  readonly supplier_total: string;
  readonly paid_amount: string;
  readonly note: string | null;
  readonly erpnext_warehouse_ref: string | null;
  readonly posting_status_id: string | null;
}

export interface InvoiceLineRow {
  readonly id: string;
  readonly invoice_id: string;
  readonly line_seq: number;
  readonly receipt_id: string | null;
  readonly receipt_line_id: string | null;
  readonly tenant_product_ref: string;
  readonly product_name: string;
  readonly quantity: string;
  readonly stocking_unit: string;
  readonly unit_cost: string;
  readonly line_cost: string;
  readonly erpnext_item_ref: string | null;
}

const INVOICE_COLUMNS = `id::text AS id, basis, supplier_id::text AS supplier_id, supplier_name, supplier_tax_registration_number,
  supplier_invoice_number, invoice_date::text AS invoice_date, due_date::text AS due_date, ${STAMP('recorded_at')} AS recorded_at,
  store_id::text AS store_id, currency_code, vat_applies, net_amount::text AS net_amount, vat_amount::text AS vat_amount,
  supplier_total::text AS supplier_total, paid_amount::text AS paid_amount, note, erpnext_warehouse_ref,
  posting_status_id::text AS posting_status_id`;

const INVOICE_LINE_COLUMNS = `id::text AS id, invoice_id::text AS invoice_id, line_seq, receipt_id::text AS receipt_id,
  receipt_line_id::text AS receipt_line_id, tenant_product_ref::text AS tenant_product_ref, product_name,
  quantity::text AS quantity, stocking_unit, unit_cost::text AS unit_cost, line_cost::text AS line_cost, erpnext_item_ref`;

export async function invoiceNumberTaken(client: Q, supplierId: string, number: string): Promise<boolean> {
  const r = await client.query(`SELECT 1 FROM supplier_invoices WHERE supplier_id = $1 AND supplier_invoice_number = $2 LIMIT 1`, [
    supplierId,
    number,
  ]);
  return (r.rowCount ?? 0) > 0;
}

export async function insertInvoice(
  client: Q,
  input: {
    readonly id: string;
    readonly tenantId: string;
    readonly basis: 'receipts' | 'direct';
    readonly supplier: SupplierRow;
    readonly supplierInvoiceNumber: string;
    readonly invoiceDate: string;
    readonly dueDate: string;
    readonly storeId: string | null;
    readonly currencyCode: string;
    readonly vatApplies: boolean;
    readonly netAmount: string;
    readonly supplierTotal: string;
    readonly note: string | null;
    readonly createdBy: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO supplier_invoices
       (id, tenant_id, basis, supplier_id, supplier_name, supplier_tax_registration_number, supplier_invoice_number,
        invoice_date, due_date, store_id, currency_code, vat_applies, net_amount, supplier_total, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9::date, $10, $11, $12, $13::numeric(19,6), $14::numeric(19,6), $15, $16)`,
    [
      input.id,
      input.tenantId,
      input.basis,
      input.supplier.id,
      input.supplier.name,
      input.supplier.tax_registration_number,
      input.supplierInvoiceNumber,
      input.invoiceDate,
      input.dueDate,
      input.storeId,
      input.currencyCode,
      input.vatApplies,
      input.netAmount,
      input.supplierTotal,
      input.note,
      input.createdBy,
    ],
  );
}

export interface InvoiceLineInsert {
  readonly id: string;
  readonly lineSeq: number;
  readonly receiptId: string | null;
  readonly receiptLineId: string | null;
  readonly tenantProductRef: string;
  readonly productName: string;
  readonly quantity: string;
  readonly stockingUnit: string;
  readonly unitCost: string;
  readonly lineCost: string;
  readonly erpnextItemRef: string | null;
  readonly movementId: string | null;
}

export async function insertInvoiceLines(client: Q, tenantId: string, invoiceId: string, lines: readonly InvoiceLineInsert[]): Promise<void> {
  for (const l of lines) {
    await client.query(
      `INSERT INTO supplier_invoice_lines
         (id, tenant_id, invoice_id, line_seq, receipt_id, receipt_line_id, tenant_product_ref, product_name, quantity,
          stocking_unit, unit_cost, line_cost, erpnext_item_ref, movement_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::numeric(19,4), $10, $11::numeric(19,6), $12::numeric(19,6), $13, $14)`,
      [
        l.id,
        tenantId,
        invoiceId,
        l.lineSeq,
        l.receiptId,
        l.receiptLineId,
        l.tenantProductRef,
        l.productName,
        l.quantity,
        l.stockingUnit,
        l.unitCost,
        l.lineCost,
        l.erpnextItemRef,
        l.movementId,
      ],
    );
  }
}

/** Link the billed receipts to the invoice (each was checked unbilled under `FOR UPDATE`). */
export async function markReceiptsBilled(client: Q, invoiceId: string, receiptIds: readonly string[]): Promise<void> {
  await client.query(`UPDATE goods_receipts SET invoice_id = $1 WHERE id = ANY($2::uuid[]) AND invoice_id IS NULL`, [invoiceId, receiptIds]);
}

/** Freeze the warehouse of a `direct` invoice (just before its posting intent, and when it is sent again, RTV-79). */
export async function freezeInvoiceWarehouse(client: Q, invoiceId: string, warehouseRef: string): Promise<void> {
  await client.query(`UPDATE supplier_invoices SET erpnext_warehouse_ref = $2 WHERE id = $1`, [invoiceId, warehouseRef]);
}

/** RTV-79: freeze the ERPNext Items of a refused `direct` invoice again, from the current mapping. */
export async function refreezeInvoiceItems(client: Q, invoiceId: string, itemRefs: ReadonlyMap<string, string>): Promise<void> {
  await client.query(
    `UPDATE supplier_invoice_lines AS l SET erpnext_item_ref = m.item_ref
       FROM unnest($2::uuid[], $3::text[]) AS m(product_id, item_ref)
      WHERE l.invoice_id = $1 AND l.tenant_product_ref = m.product_id`,
    [invoiceId, [...itemRefs.keys()], [...itemRefs.values()]],
  );
}

export async function loadInvoice(client: Q, id: string): Promise<InvoiceRow | null> {
  const r = await client.query<InvoiceRow>(`SELECT ${INVOICE_COLUMNS} FROM supplier_invoices WHERE id = $1`, [id]);
  return r.rows[0] ?? null;
}

/** The invoices among `ids`, locked for the payment that settles them, in id order (a fixed lock order). */
export async function lockInvoices(client: Q, ids: readonly string[]): Promise<InvoiceRow[]> {
  const r = await client.query<InvoiceRow>(`SELECT ${INVOICE_COLUMNS} FROM supplier_invoices WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [ids]);
  return r.rows;
}

export async function loadInvoiceLines(client: Q, invoiceIds: readonly string[]): Promise<InvoiceLineRow[]> {
  if (invoiceIds.length === 0) return [];
  const r = await client.query<InvoiceLineRow>(
    `SELECT ${INVOICE_LINE_COLUMNS} FROM supplier_invoice_lines WHERE invoice_id = ANY($1::uuid[]) ORDER BY invoice_id, line_seq`,
    [invoiceIds],
  );
  return r.rows;
}

/** One page of the tenant's invoices, newest first by (recorded_at, id), after the keyset `after` when given. */
export async function listInvoices(
  client: Q,
  input: {
    readonly supplierId: string | null;
    readonly payment: InvoicePayment | null;
    readonly after: { readonly recordedAt: string; readonly id: string } | null;
    readonly limit: number;
  },
): Promise<InvoiceRow[]> {
  const r = await client.query<InvoiceRow>(
    `SELECT ${INVOICE_COLUMNS} FROM supplier_invoices
      WHERE ($1::uuid IS NULL OR supplier_id = $1::uuid)
        AND ${paymentFilterSql('supplier_invoices', '$2')}
        AND ($3::timestamptz IS NULL OR (recorded_at, id) < ($3::timestamptz, $4::uuid))
      ORDER BY recorded_at DESC, id DESC
      LIMIT $5`,
    [input.supplierId, input.payment, input.after?.recordedAt ?? null, input.after?.id ?? null, input.limit],
  );
  return r.rows;
}

// ---- supplier payments ---------------------------------------------------------------------------------------------

export interface PaymentRow {
  readonly id: string;
  readonly supplier_id: string;
  readonly supplier_name: string;
  readonly supplier_tax_registration_number: string | null;
  readonly business_date: string;
  readonly recorded_at: string;
  readonly method: 'cash' | 'bank_transfer';
  readonly store_id: string | null;
  readonly currency_code: string;
  readonly amount: string;
  readonly reference: string | null;
  readonly note: string | null;
  readonly posting_status_id: string | null;
}

export interface AllocationRow {
  readonly payment_id: string;
  readonly invoice_id: string;
  readonly alloc_seq: number;
  readonly amount: string;
}

const PAYMENT_COLUMNS = `id::text AS id, supplier_id::text AS supplier_id, supplier_name, supplier_tax_registration_number,
  business_date::text AS business_date, ${STAMP('recorded_at')} AS recorded_at, method, store_id::text AS store_id, currency_code,
  amount::text AS amount, reference, note, posting_status_id::text AS posting_status_id`;

export async function insertPayment(
  client: Q,
  input: {
    readonly id: string;
    readonly tenantId: string;
    readonly supplier: SupplierRow;
    readonly businessDate: string;
    readonly method: 'cash' | 'bank_transfer';
    readonly storeId: string | null;
    readonly currencyCode: string;
    readonly amount: string;
    readonly reference: string | null;
    readonly note: string | null;
    readonly createdBy: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO supplier_payments
       (id, tenant_id, supplier_id, supplier_name, supplier_tax_registration_number, business_date, method, store_id,
        currency_code, amount, reference, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10::numeric(19,6), $11, $12, $13)`,
    [
      input.id,
      input.tenantId,
      input.supplier.id,
      input.supplier.name,
      input.supplier.tax_registration_number,
      input.businessDate,
      input.method,
      input.storeId,
      input.currencyCode,
      input.amount,
      input.reference,
      input.note,
      input.createdBy,
    ],
  );
}

/**
 * The allocations, in request order. `paid_amount` is raised only on an invoice that never went to ERPNext: for one that
 * did, ERPNext holds what is owed (RTV-42).
 */
export async function insertAllocations(
  client: Q,
  tenantId: string,
  paymentId: string,
  allocations: readonly { readonly invoiceId: string; readonly amount: string }[],
): Promise<void> {
  for (const [i, a] of allocations.entries()) {
    await client.query(
      `INSERT INTO supplier_payment_allocations (payment_id, tenant_id, invoice_id, alloc_seq, amount)
       VALUES ($1, $2, $3, $4, $5::numeric(19,6))`,
      [paymentId, tenantId, a.invoiceId, i + 1, a.amount],
    );
    await client.query(`UPDATE supplier_invoices SET paid_amount = paid_amount + $2::numeric(19,6) WHERE id = $1 AND posting_status_id IS NULL`, [
      a.invoiceId,
      a.amount,
    ]);
  }
}

export interface CreditRow {
  readonly payment_id: string;
  readonly return_id: string;
  readonly amount: string;
}

/** RTV-42: the supplier credit a payment uses, in request order. */
export async function insertCredits(
  client: Q,
  tenantId: string,
  paymentId: string,
  credits: readonly { readonly returnId: string; readonly amount: string }[],
): Promise<void> {
  for (const [i, c] of credits.entries()) {
    await client.query(
      `INSERT INTO supplier_payment_credits (payment_id, tenant_id, return_id, credit_seq, amount)
       VALUES ($1, $2, $3, $4, $5::numeric(19,6))`,
      [paymentId, tenantId, c.returnId, i + 1, c.amount],
    );
  }
}

export async function loadCredits(client: Q, paymentIds: readonly string[]): Promise<CreditRow[]> {
  if (paymentIds.length === 0) return [];
  const r = await client.query<CreditRow>(
    `SELECT payment_id::text AS payment_id, return_id::text AS return_id, amount::text AS amount
       FROM supplier_payment_credits WHERE payment_id = ANY($1::uuid[]) ORDER BY payment_id, credit_seq`,
    [paymentIds],
  );
  return r.rows;
}

export async function loadPayment(client: Q, id: string): Promise<PaymentRow | null> {
  const r = await client.query<PaymentRow>(`SELECT ${PAYMENT_COLUMNS} FROM supplier_payments WHERE id = $1`, [id]);
  return r.rows[0] ?? null;
}

export async function loadAllocations(client: Q, paymentIds: readonly string[]): Promise<AllocationRow[]> {
  if (paymentIds.length === 0) return [];
  const r = await client.query<AllocationRow>(
    `SELECT payment_id::text AS payment_id, invoice_id::text AS invoice_id, alloc_seq, amount::text AS amount
       FROM supplier_payment_allocations WHERE payment_id = ANY($1::uuid[]) ORDER BY payment_id, alloc_seq`,
    [paymentIds],
  );
  return r.rows;
}

/** One page of the tenant's payments, newest first by (recorded_at, id), after the keyset `after` when given. */
export async function listPayments(
  client: Q,
  input: {
    readonly supplierId: string | null;
    readonly after: { readonly recordedAt: string; readonly id: string } | null;
    readonly limit: number;
  },
): Promise<PaymentRow[]> {
  const r = await client.query<PaymentRow>(
    `SELECT ${PAYMENT_COLUMNS} FROM supplier_payments
      WHERE ($1::uuid IS NULL OR supplier_id = $1::uuid)
        AND ($2::timestamptz IS NULL OR (recorded_at, id) < ($2::timestamptz, $3::uuid))
      ORDER BY recorded_at DESC, id DESC
      LIMIT $4`,
    [input.supplierId, input.after?.recordedAt ?? null, input.after?.id ?? null, input.limit],
  );
  return r.rows;
}
