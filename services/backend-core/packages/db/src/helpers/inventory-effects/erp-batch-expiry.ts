/**
 * The expiry date ERPNext last reported for one batch (RTV-121).
 *
 * Nothing is stored for it: every 017 stock run keeps its Bin report, and each
 * report lists the batches ERPNext holds with a non-zero quantity. The answer
 * is the report read last, over the tenant's stores that still have an active
 * stock warehouse map, that lists the batch. A complete report counts while its
 * run is still being compared: its dates are applied, or about to be. An older
 * report still answers for a batch that sold out since, and a store that left
 * ERPNext never answers.
 *
 * `undefined` means unknown: the identity has no ERPNext Batch, or none of the
 * newest {@link MAX_RUNS_READ} runs lists it. Unknown is not "no expiry", which
 * is `expiryDate: null`.
 *
 * Runs on the caller's client under its tenant context (RLS).
 */
import type { PoolClient } from "pg";

import { stockRunReportCompleteSql } from "../stock-reconciliation-run";

/** How many runs are read at most: `readAt` of each, then their batches until one lists the batch. */
const MAX_RUNS_READ = 100;

export interface ErpBatchExpiry {
  /** `YYYY-MM-DD`, or null when ERPNext's Batch has no expiry date. */
  readonly expiryDate: string | null;
}

export async function lastReportedErpExpiry(
  client: Pick<PoolClient, "query">,
  input: { readonly tenantId: string; readonly identityId: string },
): Promise<ErpBatchExpiry | undefined> {
  const r = await client.query<{ expiry_date: string | null }>(
    `SELECT listed.expiry_date
       FROM (SELECT candidate.id, (candidate.summary->'bin_view_report'->>'readAt')::timestamptz AS read_at
               FROM (SELECT run.id, run.started_at, run.summary
                       FROM erpnext_reconciliation_run run
                      WHERE run.tenant_id = $1 AND run.kind = 'stock' AND ${stockRunReportCompleteSql("run")}
                        AND EXISTS (SELECT 1 FROM erpnext_warehouse_map w
                                     WHERE w.store_id = run.store_id AND w.purpose = 'stock' AND w.retired_at IS NULL)
                      ORDER BY run.started_at DESC, run.id DESC
                      LIMIT ${MAX_RUNS_READ}) candidate
              ORDER BY read_at DESC NULLS LAST, candidate.started_at DESC, candidate.id DESC) newest
      CROSS JOIN LATERAL (
        SELECT NULLIF(b.value->>'expiryDate', '') AS expiry_date
          FROM erpnext_reconciliation_run run
          JOIN erpnext_tracking_map m ON m.tracking_identity_id = $2 AND m.kind = 'batch'
         CROSS JOIN LATERAL jsonb_array_elements(COALESCE(run.summary->'bin_view_report'->'entries', '[]'::jsonb)) AS e(value)
         CROSS JOIN LATERAL jsonb_array_elements(COALESCE(e.value->'tracking'->'batches', '[]'::jsonb)) AS b(value)
         WHERE run.id = newest.id
           AND b.value->'batchRef'->>'name' = m.erpnext_ref
         LIMIT 1) listed
      ORDER BY newest.read_at DESC NULLS LAST
      LIMIT 1`,
    [input.tenantId, input.identityId],
  );
  const row = r.rows[0];
  return row === undefined ? undefined : { expiryDate: row.expiry_date };
}

/**
 * The same for every mapped batch, as a query relation for the safety findings: one row per tracking identity
 * (`tracking_identity_id`, `expiry_date` text, null: ERPNext has no date). It reads only the latest complete report of
 * each store that still has an active stock warehouse map, and the one read last wins; a batch none of them lists has
 * no row. `tenantParam` is the caller's tenant parameter, for example `$1`.
 */
export function latestErpBatchExpiriesRelationSql(alias: string, tenantParam: string): string {
  return `(
    SELECT DISTINCT ON (b.value->'batchRef'->>'name')
           m.tracking_identity_id, NULLIF(b.value->>'expiryDate', '') AS expiry_date
      FROM (SELECT DISTINCT ON (r.store_id) r.summary->'bin_view_report' AS rep
              FROM erpnext_reconciliation_run r
             WHERE r.tenant_id = ${tenantParam} AND r.kind = 'stock' AND ${stockRunReportCompleteSql("r")}
               AND jsonb_typeof(r.summary->'bin_view_report'->'recordedAt') = 'string'
               AND EXISTS (SELECT 1 FROM erpnext_warehouse_map w
                            WHERE w.store_id = r.store_id AND w.purpose = 'stock' AND w.retired_at IS NULL)
             ORDER BY r.store_id, (r.summary->'bin_view_report'->>'recordedAt')::timestamptz DESC, r.id DESC) snap
     CROSS JOIN LATERAL jsonb_array_elements(COALESCE(snap.rep->'entries', '[]'::jsonb)) AS e(value)
     CROSS JOIN LATERAL jsonb_array_elements(COALESCE(e.value->'tracking'->'batches', '[]'::jsonb)) AS b(value)
      JOIN erpnext_tracking_map m ON m.tenant_id = ${tenantParam} AND m.kind = 'batch' AND m.erpnext_ref = b.value->'batchRef'->>'name'
     ORDER BY b.value->'batchRef'->>'name', (snap.rep->>'readAt')::timestamptz DESC NULLS LAST
  ) ${alias}`;
}

/** True when expiry `next` is later than `limit` (null: never expires; dates are `YYYY-MM-DD`). */
export function outlives(next: string | null, limit: string | null): boolean {
  return limit !== null && (next === null || next > limit);
}
