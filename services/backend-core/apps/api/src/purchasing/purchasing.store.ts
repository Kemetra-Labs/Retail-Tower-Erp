/**
 * RT-1691 (W10 I-10b): the SQL of the purchasing module's own tables (migration 0154), on the caller's client and
 * tenant context. Nothing here opens a transaction; RLS scopes every statement to the caller's tenant.
 */
import type { PoolClient } from 'pg';

import type { PurchasePostingKind } from '../erp-sync';

type Q = Pick<PoolClient, 'query'>;

export const STAMP = (col: string): string =>
  `to_char((${col}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

// ---- tenant switch -------------------------------------------------------------------------------------------------

/**
 * The tenant's purchasing settings lock: the switch writer holds it exclusively, every purchase record holds it shared
 * while it reads the switch, so a document is never recorded under a switch state that changes before it commits.
 */
export async function lockPurchasingSettings(client: Q, tenantId: string, mode: 'shared' | 'exclusive'): Promise<void> {
  const fn = mode === 'shared' ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock';
  await client.query(`SELECT ${fn}(hashtextextended('tenant_purchasing_settings:' || $1::text, 0))`, [tenantId]);
}

/** Whether purchase posting is on for the tenant (dark by default: no row is off), read under the shared settings lock. */
export async function postingEnabled(client: Q, tenantId: string): Promise<boolean> {
  await lockPurchasingSettings(client, tenantId, 'shared');
  return await isPostingOn(client, tenantId);
}

/** The same without the lock, for a read that records nothing. */
export async function isPostingOn(client: Q, tenantId: string): Promise<boolean> {
  const r = await client.query<{ on: boolean }>(
    `SELECT posting_enabled AS on FROM tenant_purchasing_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  return r.rows[0]?.on === true;
}

// ---- suppliers -----------------------------------------------------------------------------------------------------

export interface SupplierRow {
  readonly id: string;
  readonly name: string;
  readonly tax_registration_number: string | null;
  readonly phone: string | null;
  readonly default_payment_terms_days: number | null;
  readonly note: string | null;
  readonly active: boolean;
  readonly version: number;
  readonly created_at: string;
  readonly updated_at: string;
}

const SUPPLIER_COLUMNS = `id::text AS id, name, tax_registration_number, phone, default_payment_terms_days, note, active, version,
  ${STAMP('created_at')} AS created_at, ${STAMP('updated_at')} AS updated_at`;

export interface SupplierFieldsInput {
  readonly name: string;
  readonly taxRegistrationNumber: string | null;
  readonly phone: string | null;
  readonly defaultPaymentTermsDays: number | null;
  readonly note: string | null;
}

export async function insertSupplier(
  client: Q,
  input: SupplierFieldsInput & { readonly id: string; readonly tenantId: string; readonly createdBy: string },
): Promise<SupplierRow> {
  const r = await client.query<SupplierRow>(
    `INSERT INTO suppliers (id, tenant_id, name, tax_registration_number, phone, default_payment_terms_days, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING ${SUPPLIER_COLUMNS}`,
    [
      input.id,
      input.tenantId,
      input.name,
      input.taxRegistrationNumber,
      input.phone,
      input.defaultPaymentTermsDays,
      input.note,
      input.createdBy,
    ],
  );
  return r.rows[0]!;
}

export async function loadSupplier(client: Q, id: string, forUpdate = false): Promise<SupplierRow | null> {
  const r = await client.query<SupplierRow>(
    `SELECT ${SUPPLIER_COLUMNS} FROM suppliers WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`,
    [id],
  );
  return r.rows[0] ?? null;
}

/** Whether another ACTIVE supplier of the tenant already has this name (case-insensitive). */
export async function activeNameTaken(client: Q, name: string, exceptId: string | null): Promise<boolean> {
  const r = await client.query(
    `SELECT 1 FROM suppliers WHERE active AND lower(name) = lower($1) AND ($2::uuid IS NULL OR id <> $2::uuid) LIMIT 1`,
    [name, exceptId],
  );
  return (r.rowCount ?? 0) > 0;
}

export async function updateSupplier(
  client: Q,
  id: string,
  fields: SupplierFieldsInput & { readonly active: boolean },
): Promise<SupplierRow> {
  const r = await client.query<SupplierRow>(
    `UPDATE suppliers
        SET name = $2, tax_registration_number = $3, phone = $4, default_payment_terms_days = $5, note = $6, active = $7,
            version = version + 1, updated_at = now()
      WHERE id = $1
      RETURNING ${SUPPLIER_COLUMNS}`,
    [id, fields.name, fields.taxRegistrationNumber, fields.phone, fields.defaultPaymentTermsDays, fields.note, fields.active],
  );
  return r.rows[0]!;
}

/** One page of suppliers by (lower(name), id), after the keyset `after` when given. */
export async function listSuppliers(
  client: Q,
  input: { readonly includeInactive: boolean; readonly after: { readonly name: string; readonly id: string } | null; readonly limit: number },
): Promise<(SupplierRow & { readonly sort_name: string })[]> {
  const r = await client.query<SupplierRow & { readonly sort_name: string }>(
    `SELECT ${SUPPLIER_COLUMNS}, lower(name) AS sort_name FROM suppliers
      WHERE ($1::boolean OR active)
        AND ($2::text IS NULL OR (lower(name), id) > ($2::text, $3::uuid))
      ORDER BY lower(name), id
      LIMIT $4`,
    [input.includeInactive, input.after?.name ?? null, input.after?.id ?? null, input.limit],
  );
  return r.rows;
}

// ---- goods receipts ------------------------------------------------------------------------------------------------

export interface ReceiptRow {
  readonly id: string;
  readonly store_id: string;
  readonly supplier_id: string;
  readonly supplier_name: string;
  readonly supplier_tax_registration_number: string | null;
  readonly business_date: string;
  readonly recorded_at: string;
  readonly supplier_delivery_note: string | null;
  readonly note: string | null;
  readonly currency_code: string;
  readonly total_cost: string;
  readonly invoice_id: string | null;
  readonly erpnext_warehouse_ref: string | null;
  readonly posting_status_id: string | null;
  readonly purchase_order_id: string | null;
}

export interface ReceiptLineRow {
  readonly id: string;
  readonly receipt_id: string;
  readonly line_seq: number;
  readonly tenant_product_ref: string;
  readonly product_name: string;
  readonly quantity: string;
  readonly stocking_unit: string;
  readonly unit_cost: string;
  readonly line_cost: string;
  readonly returned_quantity: string;
  readonly erpnext_item_ref: string | null;
  readonly movement_id: string;
  readonly purchase_order_line_id: string | null;
  readonly order_counted_quantity: string | null;
}

const RECEIPT_COLUMNS = `id::text AS id, store_id::text AS store_id, supplier_id::text AS supplier_id, supplier_name,
  supplier_tax_registration_number, business_date::text AS business_date, ${STAMP('recorded_at')} AS recorded_at,
  supplier_delivery_note, note, currency_code, total_cost::text AS total_cost, invoice_id::text AS invoice_id,
  erpnext_warehouse_ref, posting_status_id::text AS posting_status_id, purchase_order_id::text AS purchase_order_id`;

const RECEIPT_LINE_COLUMNS = `id::text AS id, receipt_id::text AS receipt_id, line_seq, tenant_product_ref::text AS tenant_product_ref,
  product_name, quantity::text AS quantity, stocking_unit, unit_cost::text AS unit_cost, line_cost::text AS line_cost,
  returned_quantity::text AS returned_quantity, erpnext_item_ref, movement_id::text AS movement_id,
  purchase_order_line_id::text AS purchase_order_line_id, order_counted_quantity::text AS order_counted_quantity`;

export async function insertReceipt(
  client: Q,
  input: {
    readonly id: string;
    readonly tenantId: string;
    readonly storeId: string;
    readonly supplier: SupplierRow;
    readonly businessDate: string;
    readonly supplierDeliveryNote: string | null;
    readonly note: string | null;
    readonly currencyCode: string;
    readonly totalCost: string;
    readonly createdBy: string;
    readonly purchaseOrderId: string | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO goods_receipts
       (id, tenant_id, store_id, supplier_id, supplier_name, supplier_tax_registration_number, business_date,
        supplier_delivery_note, note, currency_code, total_cost, created_by, purchase_order_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, $9, $10, $11::numeric(19,6), $12, $13)`,
    [
      input.id,
      input.tenantId,
      input.storeId,
      input.supplier.id,
      input.supplier.name,
      input.supplier.tax_registration_number,
      input.businessDate,
      input.supplierDeliveryNote,
      input.note,
      input.currencyCode,
      input.totalCost,
      input.createdBy,
      input.purchaseOrderId,
    ],
  );
}

export async function insertReceiptLines(
  client: Q,
  tenantId: string,
  receiptId: string,
  lines: readonly {
    readonly id: string;
    readonly lineSeq: number;
    readonly tenantProductRef: string;
    readonly productName: string;
    readonly quantity: string;
    readonly stockingUnit: string;
    readonly unitCost: string;
    readonly lineCost: string;
    readonly movementId: string;
    readonly counted: { readonly orderLineId: string; readonly quantity: string } | null;
  }[],
): Promise<void> {
  for (const l of lines) {
    await client.query(
      `INSERT INTO goods_receipt_lines
         (id, tenant_id, receipt_id, line_seq, tenant_product_ref, product_name, quantity, stocking_unit, unit_cost,
          line_cost, movement_id, purchase_order_line_id, order_counted_quantity)
       VALUES ($1, $2, $3, $4, $5, $6, $7::numeric(19,4), $8, $9::numeric(19,6), $10::numeric(19,6), $11, $12, $13::numeric(19,4))`,
      [
        l.id,
        tenantId,
        receiptId,
        l.lineSeq,
        l.tenantProductRef,
        l.productName,
        l.quantity,
        l.stockingUnit,
        l.unitCost,
        l.lineCost,
        l.movementId,
        l.counted?.orderLineId ?? null,
        l.counted?.quantity ?? null,
      ],
    );
  }
}

/** Freeze a receipt's ERP references: just before its posting intent is written, and when it is sent again (RTV-79). */
export async function freezeReceiptRefs(
  client: Q,
  receiptId: string,
  warehouseRef: string,
  itemRefs: ReadonlyMap<string, string>,
): Promise<void> {
  await client.query(
    `UPDATE goods_receipt_lines AS l SET erpnext_item_ref = m.item_ref
       FROM unnest($2::uuid[], $3::text[]) AS m(product_id, item_ref)
      WHERE l.receipt_id = $1 AND l.tenant_product_ref = m.product_id`,
    [receiptId, [...itemRefs.keys()], [...itemRefs.values()]],
  );
  await client.query(`UPDATE goods_receipts SET erpnext_warehouse_ref = $2 WHERE id = $1`, [receiptId, warehouseRef]);
}

const DOCUMENT_TABLE: Readonly<Record<PurchasePostingKind, string>> = {
  purchase_receipt: 'goods_receipts',
  purchase_invoice: 'supplier_invoices',
  supplier_payment: 'supplier_payments',
  purchase_return: 'supplier_returns',
};

/** Link a purchase document to its posting intent (written once). */
export async function linkPostingIntent(client: Q, kind: PurchasePostingKind, documentId: string, intentId: string): Promise<void> {
  await client.query(`UPDATE ${DOCUMENT_TABLE[kind]} SET posting_status_id = $2 WHERE id = $1`, [documentId, intentId]);
}

export async function loadReceipt(client: Q, id: string): Promise<ReceiptRow | null> {
  const r = await client.query<ReceiptRow>(`SELECT ${RECEIPT_COLUMNS} FROM goods_receipts WHERE id = $1`, [id]);
  return r.rows[0] ?? null;
}

/** The receipts among `ids`, locked for the invoice that bills them, in id order (a fixed lock order). */
export async function lockReceipts(client: Q, ids: readonly string[]): Promise<ReceiptRow[]> {
  const r = await client.query<ReceiptRow>(`SELECT ${RECEIPT_COLUMNS} FROM goods_receipts WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [ids]);
  return r.rows;
}

export async function loadReceiptLines(client: Q, receiptIds: readonly string[]): Promise<ReceiptLineRow[]> {
  if (receiptIds.length === 0) return [];
  const r = await client.query<ReceiptLineRow>(
    `SELECT ${RECEIPT_LINE_COLUMNS} FROM goods_receipt_lines WHERE receipt_id = ANY($1::uuid[]) ORDER BY receipt_id, line_seq`,
    [receiptIds],
  );
  return r.rows;
}

/** One page of a store's receipts, newest first by (recorded_at, id), after the keyset `after` when given. */
export async function listReceipts(
  client: Q,
  input: {
    readonly storeId: string;
    readonly supplierId: string | null;
    readonly billing: 'unbilled' | 'billed' | null;
    readonly after: { readonly recordedAt: string; readonly id: string } | null;
    readonly limit: number;
  },
): Promise<ReceiptRow[]> {
  const r = await client.query<ReceiptRow>(
    `SELECT ${RECEIPT_COLUMNS} FROM goods_receipts
      WHERE store_id = $1
        AND ($2::uuid IS NULL OR supplier_id = $2::uuid)
        AND ($3::text IS NULL OR ($3::text = 'billed') = (invoice_id IS NOT NULL))
        AND ($4::timestamptz IS NULL OR (recorded_at, id) < ($4::timestamptz, $5::uuid))
      ORDER BY recorded_at DESC, id DESC
      LIMIT $6`,
    [input.storeId, input.supplierId, input.billing, input.after?.recordedAt ?? null, input.after?.id ?? null, input.limit],
  );
  return r.rows;
}

/** Whether `businessDate` is after today in the store's time zone. */
export async function isFutureBusinessDate(client: Q, timezone: string, businessDate: string): Promise<boolean> {
  const r = await client.query<{ future: boolean }>(
    `SELECT $1::date > (now() AT TIME ZONE $2)::date AS future`,
    [businessDate, timezone],
  );
  return r.rows[0]?.future === true;
}
