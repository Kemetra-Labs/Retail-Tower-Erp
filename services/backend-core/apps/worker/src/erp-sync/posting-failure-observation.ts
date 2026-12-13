/**
 * RT-1463 — the posting half of the failure state the sync-failure alert observes, owned by `erp-sync`
 * (module-map.json: `erpnext_posting_status`). Split from `catalog/sync-failure-observation.ts` (RT-1525) when the
 * ERP sync tables left `catalog`; the predicates are unchanged.
 *
 * SELECT only. It runs on the CALLER's client, so the caller's transaction and tenant GUC stay in force. It does
 * not read `stores`: the caller keeps only live stores through the `stores` port.
 */
import type { PoolClient } from "pg";

/** One store's count of rows in a failure state. */
export interface StoreFailureCount {
  readonly storeId: string;
  readonly failureCount: number;
}

/** Per store, how many posting rows are `permanently_rejected`; ordered by store. */
export async function postingFailureCounts(client: Pick<PoolClient, "query">, tenantId: string): Promise<StoreFailureCount[]> {
  const r = await client.query<{ store_id: string; failure_count: number }>(
    `SELECT s.store_id, count(*)::int AS failure_count
       FROM erpnext_posting_status s
      WHERE s.tenant_id = $1 AND s.status = 'permanently_rejected'
      GROUP BY s.store_id
      ORDER BY s.store_id`,
    [tenantId],
  );
  return r.rows.map((row) => ({ storeId: row.store_id, failureCount: row.failure_count }));
}

/** Whether one store still has at least one `permanently_rejected` posting row. */
export async function postingFailurePresent(
  client: Pick<PoolClient, "query">,
  tenantId: string,
  storeId: string,
): Promise<boolean> {
  const r = await client.query(
    `SELECT 1 FROM erpnext_posting_status s
      WHERE s.tenant_id = $1 AND s.store_id = $2 AND s.status = 'permanently_rejected'
      LIMIT 1`,
    [tenantId, storeId],
  );
  return (r.rowCount ?? 0) > 0;
}
