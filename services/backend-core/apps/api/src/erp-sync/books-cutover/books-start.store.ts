/**
 * RTV-81 (RTV-31 slice 2a): the tenant's books start date (`books_start_dates`, migration 0179), as a public port of
 * `erp-sync`, on the caller's client (its transaction and RLS context stay in force). The rules and the audit are the
 * Console module's (`books-cutover`). Append-only: a move is a new row naming the one it replaces.
 */
import type { PoolClient } from "pg";

import { parseDocRef } from "../erpnext-posting/document-ref";

type Queryable = Pick<PoolClient, "query">;

/** The head of the tenant's (linear) chain of start dates. */
export interface BooksStartRow {
  readonly id: string;
  readonly startDate: string;
  readonly recordedAt: Date;
  readonly recordedByUserId: string;
}

export async function latestBooksStart(client: Queryable, tenantId: string): Promise<BooksStartRow | null> {
  const r = await client.query<{ id: string; start_date: string; recorded_at: Date; recorded_by_user_id: string }>(
    `SELECT b.id::text AS id, to_char(b.start_date, 'YYYY-MM-DD') AS start_date, b.recorded_at,
            b.recorded_by_user_id::text AS recorded_by_user_id
       FROM books_start_dates b
      WHERE b.tenant_id = $1
        AND NOT EXISTS (SELECT 1 FROM books_start_dates n WHERE n.replaces_id = b.id)`,
    [tenantId],
  );
  const b = r.rows[0];
  return b ? { id: b.id, startDate: b.start_date, recordedAt: b.recorded_at, recordedByUserId: b.recorded_by_user_id } : null;
}

/** Insert a start date. A second first row, or a second replacement of one row, hits a 0179 unique index (23505). */
export async function insertBooksStart(
  client: Queryable,
  s: { readonly id: string; readonly tenantId: string; readonly startDate: string; readonly replacesId: string | null; readonly recordedByUserId: string },
): Promise<void> {
  await client.query(
    `INSERT INTO books_start_dates (id, tenant_id, start_date, replaces_id, recorded_by_user_id)
     VALUES ($1, $2, $3::date, $4, $5)`,
    [s.id, s.tenantId, s.startDate, s.replacesId, s.recordedByUserId],
  );
}

/**
 * Whether ERPNext holds, or may hold, a document of the tenant that Retail Tower sent. The two rejection categories, and
 * a pending row that already failed once, mean "not known" (a document was found, or the answer never came), so they
 * count. Any other rejection never became a document, such as a sale of an unmapped product. A row the Connector pulled
 * and has not answered yet looks like one never sent: that case is left to what ERPNext itself reports.
 */
export async function mayHaveErpDocument(client: Queryable, tenantId: string): Promise<boolean> {
  const r = await client.query<{ found: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM erpnext_posting_status
                     WHERE tenant_id = $1
                       AND (status IN ('posted', 'verified_noop')
                            OR reconciliation_document_ref IS NOT NULL
                            OR rejection_category IN ('reconciliation_required', 'retry_budget_exhausted')
                            OR (status = 'pending' AND retry_count > 0))) AS found`,
    [tenantId],
  );
  return r.rows[0]?.found === true;
}

/** RTV-92: a document ERPNext holds although its Retail Tower document is from before the books started. */
export interface DocumentBeforeStart {
  readonly doctype: string;
  readonly name: string;
  readonly kind: string;
  readonly storeId: string | null;
}

/** RTV-92: what waits for the opening, and what was closed as history. */
export interface BookHistoryFigures {
  readonly waitingCount: number;
  readonly closedCount: number;
  readonly returnsOfOlderSalesCount: number;
  readonly documentsBeforeStartCount: number;
  /** The first `limit` of them. */
  readonly documentsBeforeStart: readonly DocumentBeforeStart[];
}

const CLOSED_AS_HISTORY = `tenant_id = $1 AND closed_reason IN ('before_books_start', 'return_of_older_sale')`;

export async function bookHistoryFigures(client: Queryable, tenantId: string, limit: number): Promise<BookHistoryFigures> {
  const counts = await client.query<{ waiting: number; closed: number; returns: number; documents: number }>(
    `SELECT (SELECT count(*)::int FROM erpnext_posting_status
              WHERE tenant_id = $1 AND status = 'pending' AND kind NOT IN ('opening_stock', 'opening_ledger')) AS waiting,
            count(*)::int AS closed,
            count(*) FILTER (WHERE closed_reason = 'return_of_older_sale')::int AS returns,
            count(reconciliation_document_ref)::int AS documents
       FROM erpnext_posting_status WHERE ${CLOSED_AS_HISTORY}`,
    [tenantId],
  );
  const listed = await client.query<{ ref: string; kind: string; store_id: string | null }>(
    `SELECT reconciliation_document_ref AS ref, kind, store_id::text AS store_id
       FROM erpnext_posting_status WHERE ${CLOSED_AS_HISTORY} AND reconciliation_document_ref IS NOT NULL
      ORDER BY sequence LIMIT $2`,
    [tenantId, limit],
  );
  const c = counts.rows[0]!;
  return {
    waitingCount: c.waiting,
    closedCount: c.closed,
    returnsOfOlderSalesCount: c.returns,
    documentsBeforeStartCount: c.documents,
    documentsBeforeStart: listed.rows.map((x) => ({ ...parseDocRef(x.ref)!, kind: x.kind, storeId: x.store_id })),
  };
}
