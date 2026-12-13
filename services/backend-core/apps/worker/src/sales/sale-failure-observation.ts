/**
 * RT-1525 — the sale half of the failure state the sync-failure alert observes, owned by `sales` (module-map.json:
 * `sales`). Moved from sync-failure-alert.repository.ts (RT-1034). RT-1463: the posting half moved to `erp-sync`
 * (`erp-sync/posting-failure-observation.ts`), and this file moved from `catalog/sync-failure-observation.ts` to
 * the worker `sales` port; the predicates are unchanged.
 *
 * SELECT only: it never writes a sale table. It runs on the CALLER's client, so the caller's transaction and tenant
 * GUC stay in force. It does not read `stores`: the caller keeps only live stores through the `stores` port (these
 * counts include a deleted store's rows).
 */
import type { PoolClient } from "pg";

/** One store's count of sales in `failed-needs-repair`. */
export interface StoreSaleFailureCount {
  readonly storeId: string;
  readonly failureCount: number;
}

/** Per store, how many sales are `failed-needs-repair`; ordered by store. */
export async function saleFailureCounts(client: Pick<PoolClient, "query">, tenantId: string): Promise<StoreSaleFailureCount[]> {
  const r = await client.query<{ store_id: string; failure_count: number }>(
    `SELECT sa.store_id, count(*)::int AS failure_count
       FROM sales sa
      WHERE sa.tenant_id = $1 AND sa.sync_status = 'failed-needs-repair'
      GROUP BY sa.store_id
      ORDER BY sa.store_id`,
    [tenantId],
  );
  return r.rows.map((row) => ({ storeId: row.store_id, failureCount: row.failure_count }));
}

/** Whether one store still has at least one sale in `failed-needs-repair`. */
export async function saleFailurePresent(
  client: Pick<PoolClient, "query">,
  tenantId: string,
  storeId: string,
): Promise<boolean> {
  const r = await client.query(
    `SELECT 1 FROM sales sa
      WHERE sa.tenant_id = $1 AND sa.store_id = $2 AND sa.sync_status = 'failed-needs-repair'
      LIMIT 1`,
    [tenantId, storeId],
  );
  return (r.rowCount ?? 0) > 0;
}
