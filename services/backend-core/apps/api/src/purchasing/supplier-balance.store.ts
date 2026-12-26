/**
 * RTV-42 (design version 3): what is owed to a supplier, on the caller's client and tenant context.
 *
 * For an invoice sent to ERPNext the debt is ERPNext's own figure in the latest reading (`erp-sync` keeps it); only the
 * payments ERPNext had not settled when that reading was requested are taken off on top. For an invoice recorded while
 * purchase posting was off, which ERPNext never saw, it is the total less its payments and returns.
 *
 * Every figure of one query comes from one statement, so from one snapshot: the reading, the posting outcomes and the
 * documents always belong together. A document is "in the reading" when its final outcome was recorded here before the
 * reading was requested; an outcome recorded later may or may not be in ERPNext's figure, so it counts as not in it.
 */
import type { PoolClient } from 'pg';

import {
  openingCarriedInvoicesRelationSql,
  purchasePostingOutcomesRelationSql,
  supplierBalanceDocumentsRelationSql,
  supplierBalanceReadingRelationSql,
  supplierBalanceTotalsRelationSql,
} from '../erp-sync';
import { PURCHASE_SOURCE_SYSTEM } from './purchasing.posting';

type Q = Pick<PoolClient, 'query'>;

/** The document may still change ERPNext's figure of the reading `rd`: no final outcome yet, or one recorded after it. */
const notInReading = (outcome: string): string =>
  `(${outcome}.terminal IS NOT TRUE OR rd.id IS NULL OR ${outcome}.settled_at >= rd.requested_at)`;

/**
 * Rejections that do not prove ERPNext has no document: it needs reconciliation, or the Connector never gave a final
 * answer and its attempts ran out, so a payment may still be there.
 */
const UNSURE = `rejection_category IN ('reconciliation_required', 'retry_budget_exhausted')`;

/** A payment ERPNext refused outright: it never lowered the debt there. */
const refusedPayment = (o: string): string =>
  `(${o}.status IS NOT DISTINCT FROM 'permanently_rejected' AND (${o}.${UNSURE}) IS NOT TRUE)`;
/** A payment of which it is not known whether ERPNext has it. */
const unsurePayment = (o: string): string => `(${o}.status IS NOT DISTINCT FROM 'permanently_rejected' AND (${o}.${UNSURE}) IS TRUE)`;

/**
 * ERPNext's rows of one document in the reading: cancelled or not, and its balance (null when it is not listed). The
 * match is on the UUID: under RLS a text key built from it could not use the index.
 */
const documentLateral = (alias: string, kind: 'supplier_invoice' | 'supplier_return', id: string): string => `
  LEFT JOIN LATERAL (
    SELECT bool_or(d.cancelled) AS cancelled, round(sum(d.outstanding_amount), 2) AS figure
      FROM ${supplierBalanceDocumentsRelationSql('d')}
     WHERE d.source_system = '${PURCHASE_SOURCE_SYSTEM}' AND d.document_kind = '${kind}' AND d.document_id = ${id}) ${alias} ON true`;

/** The unused credit in ERPNext of each return (`cr`) that `where` keeps, less what payments that are not in the reading use of it. */
const returnCreditsSql = (where: string): string => `
  SELECT cr.id, cr.business_date, cr.recorded_at,
         CASE WHEN doc.cancelled IS TRUE OR doc.figure IS NULL OR doc.figure >= 0 THEN 0
              ELSE greatest(-doc.figure - COALESCE(used.amount, 0), 0) END AS available
    FROM supplier_returns cr
    LEFT JOIN ${supplierBalanceReadingRelationSql('rd')} ON true
    ${documentLateral('doc', 'supplier_return', 'cr.id')}
    LEFT JOIN LATERAL (
      SELECT sum(c.amount) AS amount
        FROM supplier_payment_credits c
        JOIN supplier_payments p ON p.id = c.payment_id
        LEFT JOIN ${purchasePostingOutcomesRelationSql('po')} ON po.id = p.posting_status_id
       WHERE c.tenant_id = cr.tenant_id AND c.return_id = cr.id
         AND NOT ${refusedPayment('po')} AND ${notInReading('po')}) used ON true
   WHERE ${where}`;

/** The sums and outcomes of each invoice, before the rules. */
const INVOICE_FACTS_SQL = `
  SELECT i.id, i.supplier_id, i.vat_applies, i.supplier_total,
         -- RTV-127: an older invoice the opening carries is in ERPNext, as an opening bill.
         i.posting_status_id IS NULL AND oc.invoice_id IS NULL AS before_books,
         COALESCE(io.terminal, oc.posted, false) AS settled,
         COALESCE(s.posting_enabled, false) AS posting_on,
         CASE WHEN i.posting_status_id IS NULL AND oc.invoice_id IS NULL THEN 'before_books_start'
              WHEN doc.cancelled THEN 'cancelled'
              WHEN doc.figure IS NOT NULL THEN 'owed'
              WHEN io.status = 'permanently_rejected' OR oc.refused THEN 'refused'
              WHEN COALESCE(io.terminal, oc.posted) IS NOT TRUE THEN 'updating'
              WHEN rd.id IS NULL THEN 'not_read'
              WHEN COALESCE(io.settled_at, oc.settled_at) >= rd.requested_at THEN 'updating'
              ELSE 'nothing_owed' END AS state,
         COALESCE(doc.figure, 0) AS figure,
         COALESCE(pay.recorded, 0) AS paid, COALESCE(pay.refused, 0) AS refused,
         COALESCE(pay.unsure_in, 0) AS unsure_in,
         COALESCE(pay.waiting, 0) AS waiting,
         ret.amount AS returned, ret.credit AS return_credit, ret.blocking
    FROM supplier_invoices i
    LEFT JOIN tenant_purchasing_settings s ON s.tenant_id = i.tenant_id
    LEFT JOIN ${purchasePostingOutcomesRelationSql('io')} ON io.id = i.posting_status_id
    LEFT JOIN ${openingCarriedInvoicesRelationSql('oc')}
      ON i.posting_status_id IS NULL AND oc.tenant_id = i.tenant_id AND oc.invoice_id = i.id
    LEFT JOIN ${supplierBalanceReadingRelationSql('rd')} ON true
    ${documentLateral('doc', 'supplier_invoice', 'i.id')}
    LEFT JOIN LATERAL (
      SELECT sum(a.amount) FILTER (WHERE NOT ${refusedPayment('po')}) AS recorded,
             sum(a.amount) FILTER (WHERE ${refusedPayment('po')}) AS refused,
             sum(a.amount) FILTER (WHERE ${unsurePayment('po')} AND NOT ${notInReading('po')}) AS unsure_in,
             -- RTV-127: what was paid before the books is already off the opening bill, so it does not wait for ERPNext.
             sum(a.amount) FILTER (WHERE NOT ${refusedPayment('po')} AND ${notInReading('po')}
                                     AND (oc.invoice_id IS NULL OR p.posting_status_id IS NOT NULL)) AS waiting
        FROM supplier_payment_allocations a
        JOIN supplier_payments p ON p.id = a.payment_id
        LEFT JOIN ${purchasePostingOutcomesRelationSql('po')} ON po.id = p.posting_status_id
       WHERE a.tenant_id = i.tenant_id AND a.invoice_id = i.id) pay ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(sum(r.total_cost) FILTER (WHERE ro.status IS DISTINCT FROM 'permanently_rejected'), 0) AS amount,
             COALESCE(sum(rc.available), 0) AS credit,
             COALESCE(jsonb_agg(jsonb_build_object('returnId', r.id, 'storeId', r.store_id, 'businessDate', r.business_date,
                                                   'postingStatus', COALESCE(ro.status, 'not_enabled'))
                                ORDER BY r.recorded_at, r.id)
                        FILTER (WHERE i.posting_status_id IS NOT NULL
                                  AND (ro.status IS NOT DISTINCT FROM 'permanently_rejected' OR ${notInReading('ro')})),
                      '[]'::jsonb) AS blocking
        FROM (SELECT x.* FROM supplier_returns x WHERE x.tenant_id = i.tenant_id AND x.invoice_id = i.id
              UNION ALL
              SELECT x.* FROM goods_receipts g JOIN supplier_returns x ON x.tenant_id = g.tenant_id AND x.receipt_id = g.id
               WHERE i.posting_status_id IS NULL AND g.tenant_id = i.tenant_id AND g.invoice_id = i.id
                 AND x.invoice_id IS DISTINCT FROM i.id) r
        LEFT JOIN ${purchasePostingOutcomesRelationSql('ro')} ON ro.id = r.posting_status_id
        LEFT JOIN LATERAL (${returnCreditsSql('cr.id = r.id')}) rc ON true) ret ON true`;

/** The rules: `owed` is null when it is not known; `raw` is a before-books balance, negative when overpaid. */
const INVOICE_BALANCE_SQL = `
  SELECT f.*, o.owed,
         CASE WHEN o.owed IS NULL THEN NULL
              WHEN f.before_books THEN CASE WHEN f.posting_on THEN 0 ELSE o.owed END
              WHEN NOT f.posting_on OR f.blocking <> '[]'::jsonb THEN 0
              ELSE greatest(o.owed - f.waiting, 0) END AS available,
         CASE WHEN f.before_books THEN CASE WHEN f.vat_applies THEN 0 ELSE greatest(-o.raw, 0) END
              ELSE greatest(-f.figure, 0) + f.return_credit END AS credit,
         CASE WHEN o.owed = 0 AND f.state <> 'cancelled' THEN 'paid'
              WHEN f.paid > 0 OR f.returned > 0 THEN 'partly_paid'
              ELSE 'unpaid' END AS payment
    FROM (${INVOICE_FACTS_SQL}) f
    CROSS JOIN LATERAL (SELECT f.supplier_total - f.paid - f.returned AS raw) b
    CROSS JOIN LATERAL (
      SELECT b.raw,
             CASE f.state
               WHEN 'before_books_start' THEN CASE WHEN f.vat_applies THEN NULL ELSE greatest(b.raw, 0) END
               WHEN 'owed' THEN greatest(f.figure, 0)
               WHEN 'nothing_owed' THEN 0 END AS owed) o`;

type InvoiceBalanceState = 'before_books_start' | 'owed' | 'nothing_owed' | 'updating' | 'not_read' | 'refused' | 'cancelled';
export type InvoicePayment = 'unpaid' | 'partly_paid' | 'paid';

/** Contract `ReturnReference`, with the stored posting status. */
interface StoredReturnReference {
  readonly returnId: string;
  readonly storeId: string;
  readonly businessDate: string;
  readonly postingStatus: string;
}

export interface InvoiceBalanceRow {
  readonly id: string;
  readonly state: InvoiceBalanceState;
  /** Whether the invoice's posting has its final outcome. */
  readonly settled: boolean;
  readonly owed: string | null;
  readonly available: string | null;
  readonly credit: string;
  readonly paid: string;
  readonly not_in_erpnext: string;
  readonly payment: InvoicePayment;
  readonly blocking: readonly StoredReturnReference[];
}

/** Wide enough for every balance the feed accepts. */
const money = (expression: string): string => `(${expression})::numeric(27,6)::text`;

/** invoiceId -> its balance, for the invoices among `ids`. */
export async function invoiceBalances(client: Q, ids: readonly string[]): Promise<Map<string, InvoiceBalanceRow>> {
  if (ids.length === 0) return new Map();
  const r = await client.query<InvoiceBalanceRow>(
    `SELECT b.id::text AS id, b.state, b.settled, ${money('b.owed')} AS owed, ${money('b.available')} AS available,
            ${money('b.credit')} AS credit, ${money('b.paid')} AS paid, ${money('b.refused + b.unsure_in')} AS not_in_erpnext,
            b.payment, b.blocking
       FROM (${INVOICE_BALANCE_SQL}) b WHERE b.id = ANY($1::uuid[])`,
    [ids],
  );
  return new Map(r.rows.map((x) => [x.id, x]));
}

/** The condition that keeps the invoices of `alias` whose payment state is `parameter` (null keeps all). */
export const paymentFilterSql = (alias: string, parameter: string): string =>
  `(${parameter}::text IS NULL OR (SELECT b.payment FROM (${INVOICE_BALANCE_SQL}) b WHERE b.id = ${alias}.id) = ${parameter}::text)`;

export interface ReturnCreditRow {
  readonly id: string;
  readonly business_date: string;
  readonly available: string;
}

/** The returns of a supplier with credit left, oldest first. */
export async function supplierCredits(client: Q, supplierId: string): Promise<ReturnCreditRow[]> {
  const r = await client.query<ReturnCreditRow>(
    `SELECT c.id::text AS id, c.business_date::text AS business_date, ${money('c.available')} AS available
       FROM (${returnCreditsSql('cr.supplier_id = $1')}) c
      WHERE c.available > 0
      ORDER BY c.recorded_at, c.id`,
    [supplierId],
  );
  return r.rows;
}

/** The returns of the supplier among `ids`, locked in id order for the payment that uses their credit. */
export async function lockSupplierReturns(client: Q, supplierId: string, ids: readonly string[]): Promise<void> {
  await client.query(`SELECT 1 FROM supplier_returns WHERE supplier_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE`, [supplierId, ids]);
}

/** The named returns of a supplier, to tell the person which ones a refusal is about. */
export async function returnReferences(client: Q, supplierId: string, ids: readonly string[]): Promise<StoredReturnReference[]> {
  const r = await client.query<StoredReturnReference>(
    `SELECT r.id::text AS "returnId", r.store_id::text AS "storeId", r.business_date::text AS "businessDate",
            COALESCE(ro.status, 'not_enabled') AS "postingStatus"
       FROM supplier_returns r
       LEFT JOIN ${purchasePostingOutcomesRelationSql('ro')} ON ro.id = r.posting_status_id
      WHERE r.supplier_id = $1 AND r.id = ANY($2::uuid[])
      ORDER BY r.recorded_at, r.id`,
    [supplierId, ids],
  );
  return r.rows;
}

export interface SupplierFiguresRow {
  /** Whether there is a reading. */
  readonly read: boolean;
  readonly balance: string;
  readonly other_items: string;
  readonly before_owed: string;
  readonly before_credit: string;
  readonly before_not_calculated: number;
}

/** A supplier's whole ERPNext balance, the part no Retail Tower document explains, and its before-books invoices. */
export async function supplierFigures(client: Q, supplierId: string): Promise<SupplierFiguresRow> {
  const r = await client.query<SupplierFiguresRow>(
    `SELECT EXISTS (SELECT 1 FROM ${supplierBalanceReadingRelationSql('rd')}) AS read,
            ${money('round(t.balance, 2)')} AS balance, ${money('round(t.balance - k.figure, 2)')} AS other_items,
            ${money('bb.owed')} AS before_owed, ${money('bb.credit')} AS before_credit, bb.not_calculated AS before_not_calculated
       FROM (SELECT COALESCE((SELECT ledger_balance FROM ${supplierBalanceTotalsRelationSql('st')}
                               WHERE st.supplier_ref = $1), 0) AS balance) t,
            (SELECT COALESCE(sum(d.outstanding_amount), 0) AS figure
               FROM (SELECT 'supplier_invoice' AS kind, id FROM supplier_invoices WHERE supplier_id = $1
                     UNION ALL
                     SELECT 'supplier_return', id FROM supplier_returns WHERE supplier_id = $1) own
               JOIN ${supplierBalanceDocumentsRelationSql('d')}
                 ON d.source_system = '${PURCHASE_SOURCE_SYSTEM}' AND d.document_kind = own.kind AND d.document_id = own.id) k,
            (SELECT COALESCE(sum(b.owed), 0) AS owed, COALESCE(sum(b.credit), 0) AS credit,
                    (count(*) FILTER (WHERE b.vat_applies))::int AS not_calculated
               FROM (${INVOICE_BALANCE_SQL}) b WHERE b.supplier_id = $1 AND b.before_books) bb`,
    [supplierId],
  );
  return r.rows[0]!;
}

/** The posting intents of the payments that name the invoice. */
export async function paymentIntentsOfInvoice(client: Q, invoiceId: string): Promise<string[]> {
  const r = await client.query<{ id: string }>(
    `SELECT DISTINCT p.posting_status_id::text AS id
       FROM supplier_payment_allocations a JOIN supplier_payments p ON p.id = a.payment_id
      WHERE a.invoice_id = $1 AND p.posting_status_id IS NOT NULL`,
    [invoiceId],
  );
  return r.rows.map((x) => x.id);
}
