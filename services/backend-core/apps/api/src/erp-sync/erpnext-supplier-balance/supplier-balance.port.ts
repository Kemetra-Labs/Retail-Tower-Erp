/**
 * RTV-42: the tenant's latest supplier balance reading, as a public port of `erp-sync`, on the caller's client.
 *
 * ERPNext computes what is owed; Backend-Core keeps only the latest reading, dated by the database clock at which it
 * was REQUESTED. Purchasing composes its balance query from the relations below (the RT-1463 fragment port), so the
 * reading, the posting outcomes and the documents are always read in one statement, one snapshot.
 */
import { newId } from "@data-pulse-2/shared";
import type { PoolClient } from "pg";

type Queryable = Pick<PoolClient, "query">;

/** How old a reading may be to pay against it. */
const SUPPLIER_BALANCE_MAX_AGE_SECONDS = 15 * 60;
/** How long a request waits for its report. The Connector asks about once a minute. */
const REQUEST_TTL_SECONDS = 5 * 60;
/** The contract's ceiling of rows in one reading. */
const REQUEST_MAX_ROWS = 10_000;
/** Closed requests older than this are deleted when a new one is opened (never the reading in use, nor the books in use). */
const REQUEST_RETENTION_DAYS = 7;

/** The reading in use: `id`, `requested_at`; no row when there has never been one. */
export const supplierBalanceReadingRelationSql = (alias: string): string =>
  `(SELECT id, requested_at FROM erpnext_supplier_balance_requests WHERE is_current) ${alias}`;

/** The documents of the reading in use: `source_system`, `document_kind`, `document_id`, `cancelled`, `outstanding_amount`. */
export const supplierBalanceDocumentsRelationSql = (alias: string): string => `erpnext_supplier_balance_documents ${alias}`;

/** Each supplier's whole balance in the reading in use: `supplier_ref`, `ledger_balance`; no row is a zero balance. */
export const supplierBalanceTotalsRelationSql = (alias: string): string => `erpnext_supplier_balance_totals ${alias}`;

/** Why there is no reading to pay against (contract `BalanceUnavailableReason`). */
type SupplierBalanceProblem =
  | "never_read"
  | "too_old"
  | "reading_in_progress"
  | "connector_offline"
  | "result_too_large"
  | "read_failed";

/** Contract `BalanceReading`. */
export interface SupplierBalanceReadingState {
  readonly usable: boolean;
  readonly readingAt: string | null;
  readonly problem: SupplierBalanceProblem | null;
  readonly requestedAt: string | null;
}

/**
 * The state of the tenant's reading: how old it is, whether a new one is awaited, and what is wrong. Its age is taken
 * when it is asked, not when the transaction began: a payment may have waited for a lock in between.
 */
export async function supplierBalanceReadingState(client: Queryable): Promise<SupplierBalanceReadingState> {
  const r = await client.query<{
    reading_at: Date | null;
    usable: boolean;
    awaited_at: Date | null;
    last_status: string | null;
    last_failure: string | null;
  }>(
    `SELECT cur.requested_at AS reading_at,
            COALESCE(cur.requested_at >= clock_timestamp() - make_interval(secs => $1), false) AS usable,
            opn.requested_at AS awaited_at, fin.status AS last_status, fin.failure_code AS last_failure
       FROM (SELECT 1) one
       LEFT JOIN LATERAL (SELECT requested_at FROM erpnext_supplier_balance_requests WHERE is_current) cur ON true
       LEFT JOIN LATERAL (SELECT requested_at FROM erpnext_supplier_balance_requests
                           WHERE status = 'open' AND expires_at > now()) opn ON true
       LEFT JOIN LATERAL (SELECT status, failure_code FROM erpnext_supplier_balance_requests
                           WHERE status <> 'open' OR expires_at <= now()
                           ORDER BY requested_at DESC, id DESC LIMIT 1) fin ON true`,
    [SUPPLIER_BALANCE_MAX_AGE_SECONDS],
  );
  const row = r.rows[0]!;
  return {
    usable: row.usable,
    readingAt: row.reading_at?.toISOString() ?? null,
    problem: row.usable ? null : problemOf(row),
    requestedAt: row.awaited_at?.toISOString() ?? null,
  };
}

/** The first reason that fits: a failure stays until a reading succeeds, also while a newer request is open. */
function problemOf(row: {
  reading_at: Date | null;
  awaited_at: Date | null;
  last_status: string | null;
  last_failure: string | null;
}): SupplierBalanceProblem {
  if (row.last_status === "open" || row.last_status === "expired") return "connector_offline";
  if (row.last_status === "failed") return row.last_failure === "result_too_large" ? "result_too_large" : "read_failed";
  if (row.awaited_at !== null) return "reading_in_progress";
  return row.reading_at === null ? "never_read" : "too_old";
}

/**
 * Ask ERPNext for a new reading, unless one is already awaited (the partial unique index keeps one open request per
 * tenant). A request nobody answered in time becomes `expired` first, so a lost report never blocks later readings.
 */
export async function requestSupplierBalanceReading(client: Queryable, tenantId: string, currencyCode: string): Promise<void> {
  await client.query(
    `UPDATE erpnext_supplier_balance_requests SET status = 'expired'
      WHERE tenant_id = $1 AND status = 'open' AND expires_at <= now()`,
    [tenantId],
  );
  const opened = await client.query(
    `INSERT INTO erpnext_supplier_balance_requests (id, tenant_id, currency_code, max_rows, expires_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))
     ON CONFLICT (tenant_id) WHERE status = 'open' DO NOTHING`,
    [newId(), tenantId, currencyCode, REQUEST_MAX_ROWS, REQUEST_TTL_SECONDS],
  );
  if ((opened.rowCount ?? 0) === 0) return;
  await client.query(
    `DELETE FROM erpnext_supplier_balance_requests
      WHERE tenant_id = $1 AND status <> 'open' AND NOT is_current AND requested_at < now() - make_interval(days => $2)
        AND id IS DISTINCT FROM (SELECT id FROM erpnext_supplier_balance_requests
                                  WHERE tenant_id = $1 AND books_history IS NOT NULL
                                  ORDER BY requested_at DESC, id DESC LIMIT 1)`,
    [tenantId, REQUEST_RETENTION_DAYS],
  );
}

/** RTV-87: what the newest request that carries ERPNext's answer says about the books (contract `Books`). */
export interface ErpBooksReport {
  readonly history: "none" | "present";
  readonly fiscalYears: readonly { readonly startDate: string; readonly endDate: string }[];
  /** RTV-92: ERPNext keeps the entries of a cancelled document live. Null when the Connector did not say. */
  readonly immutableLedger: boolean | null;
  /** RTV-92: the Connector can check that the books are empty just before it posts. Null, as an older one: it cannot. */
  readonly emptyBooksCheck: boolean | null;
  /** Asked for at most 15 minutes ago, judged when this is read and not when the transaction began. */
  readonly fresh: boolean;
}

/** Null when ERPNext never answered. A later report without the books does not replace an earlier answer. */
export async function latestErpBooksReport(client: Queryable, tenantId: string): Promise<ErpBooksReport | null> {
  const r = await client.query<ErpBooksReport>(
    `SELECT books_history AS history, books_fiscal_years AS "fiscalYears",
            books_immutable_ledger AS "immutableLedger", books_empty_check AS "emptyBooksCheck",
            requested_at >= clock_timestamp() - make_interval(secs => $2) AS fresh
       FROM erpnext_supplier_balance_requests
      WHERE tenant_id = $1 AND books_history IS NOT NULL
      ORDER BY requested_at DESC, id DESC LIMIT 1`,
    [tenantId, SUPPLIER_BALANCE_MAX_AGE_SECONDS],
  );
  return r.rows[0] ?? null;
}

/** RTV-90: one live or draft document in ERPNext that carries an opening reference of Retail Tower. */
export interface OpeningDocument {
  /** `opening_stock:<part>`, or `opening_ledger:<batch>` with a `#row` suffix. */
  readonly externalId: string;
  readonly doctype: "Stock Reconciliation" | "Sales Invoice" | "Purchase Invoice" | "Journal Entry";
  readonly name: string;
  readonly state: "submitted" | "draft" | "in_progress";
}

export interface OpeningDocumentsReport {
  /** This clock. Everything ERPNext had committed by then is in the answer. */
  readonly requestedAt: Date;
  /** Asked for at most 15 minutes ago, judged when this is read and not when the transaction began. */
  readonly fresh: boolean;
  readonly documents: readonly OpeningDocument[];
}

/** The newest answer, or null when ERPNext never gave one. */
export async function latestOpeningDocuments(client: Queryable, tenantId: string): Promise<OpeningDocumentsReport | null> {
  const r = await client.query<OpeningDocumentsReport>(
    `SELECT requested_at AS "requestedAt", opening_documents AS documents,
            requested_at >= clock_timestamp() - make_interval(secs => $2) AS fresh
       FROM erpnext_supplier_balance_requests
      WHERE tenant_id = $1 AND opening_documents IS NOT NULL
      ORDER BY requested_at DESC, id DESC LIMIT 1`,
    [tenantId, SUPPLIER_BALANCE_MAX_AGE_SECONDS],
  );
  return r.rows[0] ?? null;
}
