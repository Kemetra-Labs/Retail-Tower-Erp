/**
 * RTV-92 — a tenant that recorded a books start date (`books_start_dates`): when its postings wait for its opening
 * balances, and which postings are history that never goes to ERPNext. The feed, the opening's submit, the worker, the
 * transfers and the sale effects switch all ask here, so neither rule is written twice. A tenant without a start date
 * never waits and has no history: nothing changes for it.
 *
 * Every statement runs on the caller's client (its transaction and RLS context stay in force).
 */
import type { PoolClient } from "pg";

import type { PostingClosedReason } from "./posting-failure";

type Queryable = Pick<PoolClient, "query">;

/** SQL: the tenant's start date, `start_date`; no row when none was recorded. `tenant` is a bind parameter, as `$1::uuid`. */
const startDateSql = (tenant: string): string =>
  `SELECT sd.start_date FROM books_start_dates sd
    WHERE sd.tenant_id = ${tenant}
      AND NOT EXISTS (SELECT 1 FROM books_start_dates sn WHERE sn.replaces_id = sd.id)`;

/**
 * SQL (boolean): a start date exists and the ledger of the latest opening has not posted. Worked out each time, so there
 * is no stored switch that could be wrong.
 */
export const booksWaitSql = (tenant: string): string =>
  `(EXISTS (SELECT 1 FROM books_start_dates sd WHERE sd.tenant_id = ${tenant})
    AND NOT EXISTS (
      SELECT 1 FROM books_cutover_batches ob
        JOIN books_cutover_parts ol ON ol.batch_id = ob.id AND ol.kind = 'opening_ledger'
        JOIN erpnext_posting_status ols ON ols.id = ol.posting_status_id
       WHERE ob.tenant_id = ${tenant} AND ols.status IN ('posted', 'verified_noop')
         AND NOT EXISTS (SELECT 1 FROM books_cutover_batches onx WHERE onx.replaces_batch_id = ob.id)))`;

/** SQL (timestamptz): when the opening of a tenant with a start date posted, which ended its wait; NULL before, or without a date. */
export const booksOpenedAtSql = (tenant: string): string =>
  `(SELECT max(COALESCE(ls.posted_at, ls.updated_at)) FROM books_cutover_parts lp
      JOIN erpnext_posting_status ls ON ls.id = lp.posting_status_id AND ls.status IN ('posted', 'verified_noop')
     WHERE lp.tenant_id = ${tenant} AND lp.kind = 'opening_ledger'
       AND EXISTS (SELECT 1 FROM books_start_dates sd WHERE sd.tenant_id = ${tenant}))`;

/** The tenant's wait, or null when it has no start date. */
export interface BooksWait {
  readonly startDate: string;
  readonly since: Date;
  readonly waiting: boolean;
}

export async function readBooksWait(client: Queryable, tenantId: string): Promise<BooksWait | null> {
  const r = await client.query<{ start_date: string; since: Date; waiting: boolean }>(
    `SELECT to_char(s.start_date, 'YYYY-MM-DD') AS start_date, ${booksWaitSql("$1::uuid")} AS waiting,
            (SELECT min(recorded_at) FROM books_start_dates WHERE tenant_id = $1::uuid) AS since
       FROM (${startDateSql("$1::uuid")}) s`,
    [tenantId],
  );
  const w = r.rows[0];
  return w ? { startDate: w.start_date, since: w.since, waiting: w.waiting } : null;
}

/**
 * The opening is in: put every waiting posting of the tenant back in the feed, past the Connector's cursor, one after
 * another in the order they had. `sequence` is an identity, so only the database can give the new numbers, in the order
 * in which it visits the rows. One UPDATE is three times as fast as one per row (50,000 rows: under 3 seconds, not 8,
 * while the feed lock is held), but SQL does not promise its order. So the plan is held to a hash join that reads the
 * list from first to last and looks each id up among the tenant's rows:
 *   - no nested loop: while the statistics still show a tenant with few postings, the planner expects one row, loops
 *     over the list inside the rows and takes a minute or more for 20,000 (RTV-92);
 *   - the list is padded with NULLs, which match nothing, so that it is always the larger side and never the hashed one;
 *   - enough `work_mem` that the hash stays in one batch, because batches lose the order.
 * The result is still checked, and a wrong order is put right row by row.
 * A `DO` block takes no parameters: the tenant is the one of the transaction's RLS context. The caller holds the
 * tenant's feed sequence lock.
 */
export async function releaseWaitingPostings(client: Queryable): Promise<void> {
  await client.query(`DO $$
DECLARE
  waiting uuid[] := ARRAY(
    SELECT id FROM erpnext_posting_status
     WHERE tenant_id = current_setting('app.current_tenant')::uuid AND status = 'pending'
       AND kind NOT IN ('opening_stock', 'opening_ledger')
     ORDER BY sequence);
  padded uuid[] := waiting || array_fill(NULL::uuid, ARRAY[10 * cardinality(waiting)]);
  nestloop text := current_setting('enable_nestloop');
  mergejoin text := current_setting('enable_mergejoin');
  memory text := current_setting('work_mem');
  one uuid;
BEGIN
  PERFORM set_config('enable_nestloop', 'off', true), set_config('enable_mergejoin', 'off', true),
          set_config('work_mem', '128MB', true);
  UPDATE erpnext_posting_status p SET sequence = DEFAULT
    FROM unnest(padded) WITH ORDINALITY w(id, n) WHERE p.id = w.id;
  IF EXISTS (SELECT 1 FROM (SELECT p.sequence, lag(p.sequence) OVER (ORDER BY w.n) AS before
                              FROM unnest(waiting) WITH ORDINALITY w(id, n) JOIN erpnext_posting_status p ON p.id = w.id) x
              WHERE x.before > x.sequence) THEN
    FOREACH one IN ARRAY waiting LOOP
      UPDATE erpnext_posting_status SET sequence = DEFAULT WHERE id = one;
    END LOOP;
  END IF;
  PERFORM set_config('enable_nestloop', nestloop, true), set_config('enable_mergejoin', mergejoin, true),
          set_config('work_mem', memory, true);
END $$`);
}

/**
 * What is history, once the tenant has a start date AND has submitted an opening: `id` and `reason` of its unfinished
 * posting rows whose document is dated before the start.
 *   - a sale by its business date;
 *   - a return, refund or void of such a sale: `before_books_start` when it is dated before the start too, else
 *     `return_of_older_sale` (ERPNext has no sale to reverse);
 *   - both legs of a transfer by the dispatch day stored with the dispatch: the opening already holds goods that were on
 *     the way, whenever they arrive;
 *   - a stock count by the day it was cut.
 * Purchases are not here: their rows are never closed (migration 0190), and the submit refuses them.
 * Neither is drawer cash (RTV-111): a shift posts only when it was opened and received on or after the start, so none of
 * its facts is dated before it. They wait for the opening like the rest.
 */
const HISTORY_SQL = `
  SELECT p.id, CASE WHEN p.kind = 'reversal' AND rev.own_date >= start.start_date THEN 'return_of_older_sale'
                    ELSE 'before_books_start' END AS reason
    FROM (${startDateSql("$1::uuid")}) start
    JOIN erpnext_posting_status p ON p.tenant_id = $1::uuid
    LEFT JOIN sales s ON s.id = p.sale_id AND p.kind IN ('sale_post', 'reversal')
    LEFT JOIN LATERAL (
      SELECT v.business_date AS own_date FROM sale_voids v WHERE v.id = p.source_ref_id
      UNION ALL SELECT b.business_date FROM sale_returns b WHERE b.id = p.source_ref_id
      UNION ALL SELECT store_business_date(f.store_id, f.refunded_at) FROM sale_refunds f WHERE f.id = p.source_ref_id
    ) rev ON p.kind = 'reversal'
    LEFT JOIN transfer_postings leg ON leg.intent_id = p.id
    LEFT JOIN transfer_postings dispatch ON dispatch.transfer_id = leg.transfer_id AND dispatch.receipt_id IS NULL
   WHERE EXISTS (SELECT 1 FROM books_cutover_batches WHERE tenant_id = $1::uuid)
     AND p.status IN ('pending', 'failed_transient', 'permanently_rejected') AND p.closed_reason IS NULL
     AND ($2::uuid[] IS NULL OR p.id = ANY($2::uuid[]))
     AND CASE p.kind
           WHEN 'sale_post' THEN s.business_date
           WHEN 'reversal' THEN s.business_date
           WHEN 'transfer_dispatch' THEN dispatch.business_date
           WHEN 'transfer_receive' THEN dispatch.business_date
           WHEN 'inventory_count' THEN store_business_date(p.store_id, p.count_posting_datetime::timestamptz)
           WHEN 'stock_write_off' THEN (SELECT store_business_date(m.store_id, m.occurred_at)
                                          FROM stock_movements m WHERE m.id = p.source_ref_id)
         END < start.start_date`;

/** A posting row this call closed. */
interface ClosedPosting {
  readonly id: string;
  readonly kind: string;
  readonly reason: PostingClosedReason;
}

/**
 * Close the tenant's history, for good: the rows of `HISTORY_SQL`, all of them or the given ones. A row that ERPNext
 * refused keeps its own category, message and document. The stock effects of a closed row need no ERPNext document any
 * more, so they become `erp_neutral`; so do those of a receipt whose dispatch is closed, which never gets a row.
 * The caller holds the tenant's feed sequence lock.
 */
export async function closeBooksHistory(
  client: Queryable,
  tenantId: string,
  postingStatusIds: readonly string[] | null = null,
): Promise<ClosedPosting[]> {
  // All of them at once is a join of large lists. With statistics from when the tenant had few postings, the planner
  // expects one row and nests the loops, which reads one list once for every row of the other (RTV-92). The given ids of
  // the one-row callers keep their index lookups.
  const all = postingStatusIds === null;
  if (all) await client.query("SET LOCAL enable_nestloop = off");
  const r = await client.query<ClosedPosting>(
    `WITH history AS (${HISTORY_SQL})
     UPDATE erpnext_posting_status p
        SET status = 'permanently_rejected', rejection_category = COALESCE(p.rejection_category, h.reason),
            closed_reason = h.reason, updated_at = now()
       FROM history h
      WHERE p.id = h.id
      RETURNING p.id::text AS id, p.kind, p.closed_reason AS reason`,
    [tenantId, postingStatusIds],
  );
  if (r.rows.length > 0) await settleEffectsOfClosed(client, tenantId, r.rows);
  if (all) await client.query("SET LOCAL enable_nestloop = on");
  return r.rows;
}

async function settleEffectsOfClosed(client: Queryable, tenantId: string, closed: readonly ClosedPosting[]): Promise<void> {
  await client.query(
    `UPDATE inventory_effect_integration i
        SET state = 'erp_neutral', posting_status_id = NULL, erp_document_ref = NULL, erp_confirmed_at = NULL,
            state_reason = p.closed_reason, updated_at = now()
       FROM erpnext_posting_status p
      WHERE i.tenant_id = $1::uuid AND p.id = i.posting_status_id AND p.id = ANY($2::uuid[])`,
    [tenantId, closed.map((x) => x.id)],
  );
  await settleReceiptsOfClosedDispatches(client, tenantId, null);
}

/**
 * The stock effects of receipts whose dispatch is closed as history: no posting row will ever be written for them, so
 * they need no ERPNext document. For one transfer when it is received, or for all of the tenant.
 */
export async function settleReceiptsOfClosedDispatches(client: Queryable, tenantId: string, transferId: string | null): Promise<void> {
  await client.query(
    `UPDATE inventory_effect_integration i
        SET state = 'erp_neutral', state_reason = dp.closed_reason, updated_at = now()
       FROM erpnext_posting_status dp
       JOIN transfer_postings d ON d.intent_id = dp.id AND d.receipt_id IS NULL
       JOIN shipment_transfer_receipts r ON r.transfer_id = d.transfer_id
       JOIN shipment_transfer_receipt_lines l ON l.receipt_id = r.id
      WHERE dp.tenant_id = $1::uuid AND dp.kind = 'transfer_dispatch' AND dp.closed_reason IS NOT NULL
        AND ($2::uuid IS NULL OR d.transfer_id = $2::uuid)
        AND i.effect_id = l.movement_id AND i.state = 'not_posted'`,
    [tenantId, transferId],
  );
}
