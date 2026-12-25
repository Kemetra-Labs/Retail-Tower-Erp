/**
 * The expiry date ERPNext last reported for each batch (RTV-121, RTV-131).
 *
 * It is kept on the batch's edge-map row (0193) with the time the Connector read
 * it. A stock run records every batch its report lists, whatever its Item link
 * or ERP flags say; the read taken last wins, whichever run is processed last.
 * A batch ERPNext no longer lists (quantity zero) keeps its last date. A store
 * that left ERPNext (no active stock warehouse map) no longer answers; only the
 * newest reader is kept, so a sold-out batch is unknown after that store leaves.
 *
 * Runs on the caller's client under its tenant context (RLS).
 */
import type { PoolClient } from "pg";

import { stockRunReportCompleteSql } from "../stock-reconciliation-run";

export interface ErpBatchExpiry {
  /** `YYYY-MM-DD`, or null when ERPNext's Batch has no expiry date. */
  readonly expiryDate: string | null;
}

/** A batch whose ERPNext date a run has just recorded. */
export interface RecordedErpExpiry {
  readonly identityId: string;
  readonly batchName: string;
  /** ERPNext's date (null: no expiry). */
  readonly erpExpiryDate: string | null;
  /** The date Retail Tower sells by. */
  readonly expiryDate: string | null;
}

/**
 * Record the dates of run `runId`'s complete Bin report on the batches it lists,
 * and return those for which this read is the newest one. A read without
 * `readAt` cannot be ordered and records nothing. The caller holds the tenant's
 * safety lock, which a person's correction also takes.
 */
export async function recordErpBatchExpiries(
  client: Pick<PoolClient, "query">,
  input: { readonly tenantId: string; readonly runId: string },
): Promise<RecordedErpExpiry[]> {
  const r = await client.query<{ identity_id: string; batch: string; erp: string | null; expiry: string | null }>(
    `WITH listed AS (
       SELECT DISTINCT ON (b.value->'batchRef'->>'name')
              b.value->'batchRef'->>'name' AS batch, NULLIF(b.value->>'expiryDate', '')::date AS expiry_date,
              (run.summary->'bin_view_report'->>'readAt')::timestamptz AS read_at, run.store_id
         FROM erpnext_reconciliation_run run
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(run.summary->'bin_view_report'->'entries', '[]'::jsonb))
              WITH ORDINALITY AS e(value, ord)
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(e.value->'tracking'->'batches', '[]'::jsonb)) AS b(value)
        WHERE run.id = $2 AND run.tenant_id = $1 AND ${stockRunReportCompleteSql("run")}
          AND run.summary->'bin_view_report'->>'readAt' IS NOT NULL
          AND b.value->'batchRef'->>'name' IS NOT NULL
        ORDER BY b.value->'batchRef'->>'name', e.ord
     )
     UPDATE erpnext_tracking_map m
        SET erp_expiry_date = listed.expiry_date, erp_expiry_read_at = listed.read_at,
            erp_expiry_store_id = listed.store_id
       FROM listed, tracking_identities i
      WHERE m.tenant_id = $1 AND m.kind = 'batch' AND m.erpnext_ref = listed.batch
        AND i.id = m.tracking_identity_id AND i.tenant_id = m.tenant_id
        AND (m.erp_expiry_read_at IS NULL OR listed.read_at >= m.erp_expiry_read_at)
     RETURNING i.id AS identity_id, listed.batch, listed.expiry_date::text AS erp, i.expiry_date::text AS expiry`,
    [input.tenantId, input.runId],
  );
  return r.rows.map((x) => ({ identityId: x.identity_id, batchName: x.batch, erpExpiryDate: x.erp, expiryDate: x.expiry }));
}

/** True when a batch created at or after `since` has no ERPNext date read yet. */
export async function hasUndatedErpBatchSince(
  client: Pick<PoolClient, "query">,
  input: { readonly tenantId: string; readonly since: Date },
): Promise<boolean> {
  const r = await client.query(
    `SELECT 1 FROM erpnext_tracking_map
      WHERE tenant_id = $1 AND kind = 'batch' AND erp_expiry_read_at IS NULL AND created_at >= $2
      LIMIT 1`,
    [input.tenantId, input.since],
  );
  return (r.rowCount ?? 0) > 0;
}

/** A recorded date answers only while the store that read it still has an active stock warehouse map. */
const ANSWERS_SQL = `m.kind = 'batch' AND m.erp_expiry_read_at IS NOT NULL
  AND EXISTS (SELECT 1 FROM erpnext_warehouse_map w
               WHERE w.store_id = m.erp_expiry_store_id AND w.purpose = 'stock' AND w.retired_at IS NULL)`;

/** `undefined` means unknown, which is not "no expiry" (`expiryDate: null`). */
export async function lastReportedErpExpiry(
  client: Pick<PoolClient, "query">,
  input: { readonly tenantId: string; readonly identityId: string },
): Promise<ErpBatchExpiry | undefined> {
  const r = await client.query<{ expiry_date: string | null }>(
    `SELECT m.erp_expiry_date::text AS expiry_date
       FROM erpnext_tracking_map m
      WHERE m.tenant_id = $1 AND m.tracking_identity_id = $2 AND ${ANSWERS_SQL}`,
    [input.tenantId, input.identityId],
  );
  const row = r.rows[0];
  return row === undefined ? undefined : { expiryDate: row.expiry_date };
}

/**
 * The same for every batch, as a query relation for the safety findings: one row
 * per tracking identity (`tracking_identity_id`, `expiry_date` text, null:
 * ERPNext has no date). `tenantParam` is the caller's tenant parameter, for
 * example `$1`.
 */
export function latestErpBatchExpiriesRelationSql(alias: string, tenantParam: string): string {
  return `(
    SELECT m.tracking_identity_id, m.erp_expiry_date::text AS expiry_date
      FROM erpnext_tracking_map m
     WHERE m.tenant_id = ${tenantParam} AND ${ANSWERS_SQL}
  ) ${alias}`;
}

/** True when expiry `next` is later than `limit` (null: never expires; dates are `YYYY-MM-DD`). */
export function outlives(next: string | null, limit: string | null): boolean {
  return limit !== null && (next === null || next > limit);
}
