/**
 * RTV-46: the SQL of the returns that were asked for (migration 0183), on the caller's client and tenant context. RLS scopes
 * every statement to the caller's tenant. The request itself, with its state, belongs to inventory.
 */
import type { PoolClient } from 'pg';

import type { ReturnReason } from './supplier-returns.store';

type Q = Pick<PoolClient, 'query'>;

export interface ReturnRequestRow {
  readonly request_id: string;
  readonly store_id: string;
  readonly receipt_id: string;
  readonly business_date: string;
  readonly reason: ReturnReason;
  readonly note: string | null;
  readonly goods_left: boolean;
}

interface ReturnRequestLineRow {
  readonly request_id: string;
  readonly receipt_line_id: string;
  readonly quantity: string;
  readonly unit_cost: string;
  /** More than what is left to return on the receipt line now. */
  readonly exceeds: boolean;
}

/** A request beside its receipt, supplier and, once it is recorded, its return. */
export interface ReturnRequestFactsRow extends ReturnRequestRow {
  readonly supplier_id: string;
  readonly supplier_name: string;
  readonly supplier_active: boolean;
  readonly currency_code: string;
  readonly receipt_posting_status_id: string | null;
  readonly receipt_business_date: string;
  readonly invoice_id: string | null;
  readonly return_id: string | null;
  readonly return_business_date: string | null;
}

const REQUEST_COLUMNS = `q.request_id::text AS request_id, q.store_id::text AS store_id, q.receipt_id::text AS receipt_id,
  q.business_date::text AS business_date, q.reason, q.note, q.goods_left`;

export async function insertReturnRequest(
  client: Q,
  tenantId: string,
  request: ReturnRequestRow,
  lines: readonly { readonly receiptLineId: string; readonly quantity: string }[],
): Promise<void> {
  await client.query(
    `INSERT INTO supplier_return_requests (request_id, tenant_id, store_id, receipt_id, business_date, reason, note, goods_left)
     VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8)`,
    [
      request.request_id,
      tenantId,
      request.store_id,
      request.receipt_id,
      request.business_date,
      request.reason,
      request.note,
      request.goods_left,
    ],
  );
  await client.query(
    `INSERT INTO supplier_return_request_lines (request_id, line_seq, tenant_id, receipt_line_id, quantity)
     SELECT $1, l.n, $2, l.line_id, l.quantity
       FROM unnest($3::uuid[], $4::numeric[]) WITH ORDINALITY AS l(line_id, quantity, n)`,
    [request.request_id, tenantId, lines.map((l) => l.receiptLineId), lines.map((l) => l.quantity)],
  );
}

export async function loadReturnRequest(client: Q, requestId: string): Promise<ReturnRequestRow | null> {
  const r = await client.query<ReturnRequestRow>(
    `SELECT ${REQUEST_COLUMNS} FROM supplier_return_requests q WHERE q.request_id = $1`,
    [requestId],
  );
  return r.rows[0] ?? null;
}

export async function loadReturnRequestLines(client: Q, requestIds: readonly string[]): Promise<ReturnRequestLineRow[]> {
  const r = await client.query<ReturnRequestLineRow>(
    `SELECT l.request_id::text AS request_id, l.receipt_line_id::text AS receipt_line_id, l.quantity::text AS quantity,
            g.unit_cost::text AS unit_cost, l.quantity > g.quantity - g.returned_quantity AS exceeds
       FROM supplier_return_request_lines l JOIN goods_receipt_lines g ON g.id = l.receipt_line_id
      WHERE l.request_id = ANY($1::uuid[]) ORDER BY l.request_id, l.line_seq`,
    [requestIds],
  );
  return r.rows;
}

export async function loadReturnRequestFacts(client: Q, requestIds: readonly string[]): Promise<ReturnRequestFactsRow[]> {
  const r = await client.query<ReturnRequestFactsRow>(
    `SELECT ${REQUEST_COLUMNS}, g.supplier_id::text AS supplier_id, g.supplier_name, p.active AS supplier_active, g.currency_code,
            g.posting_status_id::text AS receipt_posting_status_id, g.business_date::text AS receipt_business_date,
            (CASE WHEN s.id IS NULL THEN g.invoice_id ELSE s.invoice_id END)::text AS invoice_id,
            s.id::text AS return_id, s.business_date::text AS return_business_date
       FROM supplier_return_requests q
       JOIN goods_receipts g ON g.id = q.receipt_id
       JOIN suppliers p ON p.id = g.supplier_id
       LEFT JOIN supplier_returns s ON s.id = q.request_id
      WHERE q.request_id = ANY($1::uuid[])`,
    [requestIds],
  );
  return r.rows;
}

/** Every return ever asked for of this receipt; which of them still wait is inventory's to say. */
export async function returnRequestIdsOfReceipt(client: Q, receiptId: string): Promise<string[]> {
  const r = await client.query<{ id: string }>(
    `SELECT request_id::text AS id FROM supplier_return_requests WHERE receipt_id = $1`,
    [receiptId],
  );
  return r.rows.map((row) => row.id);
}

/** The requests of these receipts whose goods already left; which of them still wait is inventory's to say. */
export async function goodsLeftRequestIds(client: Q, receiptIds: readonly string[]): Promise<string[]> {
  const r = await client.query<{ id: string }>(
    `SELECT request_id::text AS id FROM supplier_return_requests WHERE receipt_id = ANY($1::uuid[]) AND goods_left`,
    [receiptIds],
  );
  return r.rows.map((row) => row.id);
}

/** Today's date in the store's time zone. */
export async function storeToday(client: Q, timezone: string): Promise<string> {
  const r = await client.query<{ today: string }>(`SELECT (now() AT TIME ZONE $1)::date::text AS today`, [timezone]);
  return r.rows[0]!.today;
}

/** The first instant of `day` in the store's time zone. */
export async function startOfStoreDay(client: Q, timezone: string, day: string): Promise<Date> {
  const r = await client.query<{ at: Date }>(`SELECT ($1::date)::timestamp AT TIME ZONE $2 AS at`, [day, timezone]);
  return r.rows[0]!.at;
}
