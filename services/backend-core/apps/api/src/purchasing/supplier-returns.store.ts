/**
 * RT-1691 (W10 I-10b): the SQL of returns to a supplier (migration 0154), on the caller's client and tenant context.
 * Nothing here opens a transaction; RLS scopes every statement to the caller's tenant.
 */
import type { PoolClient } from 'pg';

import type { ReceiptRow } from './purchasing.store';

type Q = Pick<PoolClient, 'query'>;

const STAMP = (col: string): string => `to_char((${col}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export type ReturnReason = 'damaged' | 'expired' | 'wrong_item' | 'excess' | 'recall' | 'other';

export interface ReturnRow {
  readonly id: string;
  readonly store_id: string;
  readonly receipt_id: string;
  readonly invoice_id: string | null;
  readonly supplier_id: string;
  readonly supplier_name: string;
  readonly supplier_tax_registration_number: string | null;
  readonly business_date: string;
  readonly recorded_at: string;
  readonly reason: ReturnReason;
  readonly note: string | null;
  readonly currency_code: string;
  readonly total_cost: string;
  readonly erpnext_warehouse_ref: string | null;
  readonly posting_status_id: string | null;
}

export interface ReturnLineRow {
  readonly id: string;
  readonly return_id: string;
  readonly line_seq: number;
  readonly receipt_line_id: string;
  readonly tenant_product_ref: string;
  readonly product_name: string;
  readonly quantity: string;
  readonly stocking_unit: string;
  readonly unit_cost: string;
  readonly line_cost: string;
  readonly erpnext_item_ref: string | null;
}

const RETURN_COLUMNS = `id::text AS id, store_id::text AS store_id, receipt_id::text AS receipt_id, invoice_id::text AS invoice_id,
  supplier_id::text AS supplier_id, supplier_name, supplier_tax_registration_number, business_date::text AS business_date,
  ${STAMP('recorded_at')} AS recorded_at, reason, note, currency_code, total_cost::text AS total_cost, erpnext_warehouse_ref,
  posting_status_id::text AS posting_status_id`;

const RETURN_LINE_COLUMNS = `id::text AS id, return_id::text AS return_id, line_seq, receipt_line_id::text AS receipt_line_id,
  tenant_product_ref::text AS tenant_product_ref, product_name, quantity::text AS quantity, stocking_unit,
  unit_cost::text AS unit_cost, line_cost::text AS line_cost, erpnext_item_ref`;

export async function insertReturn(
  client: Q,
  input: {
    readonly id: string;
    readonly tenantId: string;
    readonly receipt: ReceiptRow;
    readonly businessDate: string;
    readonly reason: ReturnReason;
    readonly note: string | null;
    readonly totalCost: string;
    readonly createdBy: string;
  },
): Promise<void> {
  const r = input.receipt;
  await client.query(
    `INSERT INTO supplier_returns
       (id, tenant_id, store_id, receipt_id, invoice_id, supplier_id, supplier_name, supplier_tax_registration_number,
        business_date, reason, note, currency_code, total_cost, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10, $11, $12, $13::numeric(19,6), $14)`,
    [
      input.id,
      input.tenantId,
      r.store_id,
      r.id,
      r.invoice_id,
      r.supplier_id,
      r.supplier_name,
      r.supplier_tax_registration_number,
      input.businessDate,
      input.reason,
      input.note,
      r.currency_code,
      input.totalCost,
      input.createdBy,
    ],
  );
}

/** The return lines, each raising its receipt line's returned quantity (checked under the receipt lock). */
export async function insertReturnLines(
  client: Q,
  tenantId: string,
  returnId: string,
  lines: readonly {
    readonly id: string;
    readonly lineSeq: number;
    readonly receiptLineId: string;
    readonly tenantProductRef: string;
    readonly productName: string;
    readonly quantity: string;
    readonly stockingUnit: string;
    readonly unitCost: string;
    readonly lineCost: string;
    readonly erpnextItemRef: string | null;
    readonly movementId: string;
  }[],
): Promise<void> {
  for (const l of lines) {
    await client.query(
      `INSERT INTO supplier_return_lines
         (id, tenant_id, return_id, line_seq, receipt_line_id, tenant_product_ref, product_name, quantity, stocking_unit,
          unit_cost, line_cost, erpnext_item_ref, movement_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::numeric(19,4), $9, $10::numeric(19,6), $11::numeric(19,6), $12, $13)`,
      [
        l.id,
        tenantId,
        returnId,
        l.lineSeq,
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
    await client.query(`UPDATE goods_receipt_lines SET returned_quantity = returned_quantity + $2::numeric(19,4) WHERE id = $1`, [
      l.receiptLineId,
      l.quantity,
    ]);
  }
}

/** Freeze the warehouse and link the posting intent (written once). */
export async function freezeReturnPosting(client: Q, returnId: string, warehouseRef: string, intentId: string): Promise<void> {
  await client.query(`UPDATE supplier_returns SET erpnext_warehouse_ref = $2, posting_status_id = $3 WHERE id = $1`, [
    returnId,
    warehouseRef,
    intentId,
  ]);
}

export async function loadReturn(client: Q, id: string): Promise<ReturnRow | null> {
  const r = await client.query<ReturnRow>(`SELECT ${RETURN_COLUMNS} FROM supplier_returns WHERE id = $1`, [id]);
  return r.rows[0] ?? null;
}

export async function loadReturnLines(client: Q, returnIds: readonly string[]): Promise<ReturnLineRow[]> {
  if (returnIds.length === 0) return [];
  const r = await client.query<ReturnLineRow>(
    `SELECT ${RETURN_LINE_COLUMNS} FROM supplier_return_lines WHERE return_id = ANY($1::uuid[]) ORDER BY return_id, line_seq`,
    [returnIds],
  );
  return r.rows;
}

/** One page of a store's returns, newest first by (recorded_at, id), after the keyset `after` when given. */
export async function listReturns(
  client: Q,
  input: { readonly storeId: string; readonly after: { readonly recordedAt: string; readonly id: string } | null; readonly limit: number },
): Promise<ReturnRow[]> {
  const r = await client.query<ReturnRow>(
    `SELECT ${RETURN_COLUMNS} FROM supplier_returns
      WHERE store_id = $1 AND ($2::timestamptz IS NULL OR (recorded_at, id) < ($2::timestamptz, $3::uuid))
      ORDER BY recorded_at DESC, id DESC
      LIMIT $4`,
    [input.storeId, input.after?.recordedAt ?? null, input.after?.id ?? null, input.limit],
  );
  return r.rows;
}
