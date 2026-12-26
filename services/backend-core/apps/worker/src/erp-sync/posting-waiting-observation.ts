/**
 * RTV-153 — the postings that have waited too long for ERPNext, owned by `erp-sync` (module-map.json:
 * `erpnext_posting_status`). SELECT only, on the CALLER's client.
 *
 * Opening parts are not counted (they have their own business-wide alert), nothing is counted while the business's
 * postings wait for its opening, and time spent in that wait does not count. A posting with no store (a supplier
 * payment) is not counted: the alert is per store.
 */
import { booksOpenedAtSql, booksWaitSql } from "@data-pulse-2/db";
import type { PoolClient } from "pg";

import type { StoreFailureCount } from "./posting-failure-observation";

/** Per store, how many postings were already waiting at `waitingSince`; ordered by store. */
export async function postingWaitingCounts(
  client: Pick<PoolClient, "query">,
  tenantId: string,
  waitingSince: Date,
): Promise<StoreFailureCount[]> {
  const r = await client.query<{ store_id: string; failure_count: number }>(
    `SELECT s.store_id, count(*)::int AS failure_count
       FROM erpnext_posting_status s
      WHERE s.tenant_id = $1 AND s.status = 'pending' AND s.store_id IS NOT NULL
        AND s.kind NOT IN ('opening_stock', 'opening_ledger')
        AND s.created_at < $2
        AND COALESCE(${booksOpenedAtSql("$1::uuid")}, s.created_at) < $2
        AND NOT ${booksWaitSql("$1::uuid")}
      GROUP BY s.store_id
      ORDER BY s.store_id`,
    [tenantId, waitingSince],
  );
  return r.rows.map((row) => ({ storeId: row.store_id, failureCount: row.failure_count }));
}
