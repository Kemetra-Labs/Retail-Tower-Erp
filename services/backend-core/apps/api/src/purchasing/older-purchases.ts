/**
 * RTV-127: what is still open on the purchases dated before the books start: each older invoice with what is left of it,
 * and the value of the older receipts that are not billed ("received, not billed"). The opening must carry exactly this.
 *
 * Only documents ERPNext never saw count: a payment or return with a posting row is sent by itself and lowers the debt
 * there. A receipt billed by an invoice that posts by itself (a late bill) is still "received, not billed": that invoice
 * clears it.
 */
import type { PoolClient } from 'pg';

import { liveApprovalRequestIds } from '../inventory';

import { COST_SCALE, CURRENCY_SCALE, QUANTITY_SCALE, fromScaled, toScaled } from './purchasing.money';

interface OlderInvoice {
  readonly invoiceId: string;
  readonly supplierId: string;
  readonly supplierName: string;
  readonly supplierInvoiceNumber: string;
  readonly invoiceDate: string;
  readonly dueDate: string;
  readonly outstandingAmount: string;
}

export interface OlderPurchases {
  readonly invoices: readonly OlderInvoice[];
  readonly receivedNotBilled: string;
}

/** `value` at quantity x cost scale, rounded half to even to the currency's cents, as ERPNext rounds a row. */
function cents(value: bigint): bigint {
  const unit = 10n ** BigInt(QUANTITY_SCALE + COST_SCALE - CURRENCY_SCALE);
  const down = value / unit;
  const twice = (value % unit) * 2n;
  return twice > unit || (twice === unit && down % 2n === 1n) ? down + 1n : down;
}

async function olderInvoices(client: PoolClient, start: string): Promise<OlderInvoice[]> {
  const r = await client.query<OlderInvoice>(
    `SELECT i.id::text AS "invoiceId", i.supplier_id::text AS "supplierId", i.supplier_name AS "supplierName",
            i.supplier_invoice_number AS "supplierInvoiceNumber", i.invoice_date::text AS "invoiceDate",
            i.due_date::text AS "dueDate", l.left_amount::numeric(27,2)::text AS "outstandingAmount"
       FROM supplier_invoices i
       CROSS JOIN LATERAL (
         SELECT i.supplier_total
                - COALESCE((SELECT sum(a.amount) FROM supplier_payment_allocations a
                              JOIN supplier_payments p ON p.id = a.payment_id AND p.tenant_id = a.tenant_id
                             WHERE a.tenant_id = i.tenant_id AND a.invoice_id = i.id AND p.posting_status_id IS NULL), 0)
                - COALESCE((SELECT sum(x.total_cost) FROM supplier_returns x
                             WHERE x.tenant_id = i.tenant_id AND x.posting_status_id IS NULL
                               AND (x.invoice_id = i.id
                                    OR x.receipt_id IN (SELECT g.id FROM goods_receipts g
                                                         WHERE g.tenant_id = i.tenant_id AND g.invoice_id = i.id))), 0)
                AS left_amount) l
      WHERE i.posting_status_id IS NULL AND i.invoice_date < $1::date AND round(l.left_amount, 2) > 0
      ORDER BY i.invoice_date, i.recorded_at, i.id`,
    [start],
  );
  return r.rows;
}

async function receivedNotBilled(client: PoolClient, start: string): Promise<string> {
  const r = await client.query<{ quantity: string; unit_cost: string }>(
    `SELECT (l.quantity - l.returned_quantity)::text AS quantity, l.unit_cost::text AS unit_cost
       FROM goods_receipts g
       JOIN goods_receipt_lines l ON l.receipt_id = g.id AND l.tenant_id = g.tenant_id
       LEFT JOIN supplier_invoices i ON i.id = g.invoice_id AND i.tenant_id = g.tenant_id
      WHERE g.posting_status_id IS NULL AND g.business_date < $1::date
        AND (g.invoice_id IS NULL OR i.posting_status_id IS NOT NULL)
        AND l.quantity > l.returned_quantity`,
    [start],
  );
  const total = r.rows.reduce(
    (sum, l) => sum + cents(toScaled(l.quantity, QUANTITY_SCALE)! * toScaled(l.unit_cost, COST_SCALE)!),
    0n,
  );
  return total === 0n ? '0' : fromScaled(total, CURRENCY_SCALE);
}

/** Both figures, under the caller's tenant context. */
export async function olderPurchases(client: PoolClient, start: string): Promise<OlderPurchases> {
  return { invoices: await olderInvoices(client, start), receivedNotBilled: await receivedNotBilled(client, start) };
}

/**
 * Whether goods of an older unposted receipt already left and still wait for a second person. The opening would count
 * them as held, and the return could not be recorded after it.
 */
export async function olderReturnsWaiting(client: PoolClient, start: string): Promise<boolean> {
  const r = await client.query<{ id: string }>(
    `SELECT q.request_id::text AS id
       FROM supplier_return_requests q
       JOIN goods_receipts g ON g.id = q.receipt_id AND g.tenant_id = q.tenant_id
      WHERE q.goods_left AND g.posting_status_id IS NULL AND g.business_date < $1::date`,
    [start],
  );
  return (await liveApprovalRequestIds(client, r.rows.map((row) => row.id))).length > 0;
}
