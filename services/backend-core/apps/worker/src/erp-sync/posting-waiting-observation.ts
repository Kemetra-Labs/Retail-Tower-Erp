/**
 * RTV-153 — the postings that have waited too long for ERPNext, owned by `erp-sync` (module-map.json:
 * `erpnext_posting_status`). SELECT only, on the CALLER's client.
 *
 * Some postings stay `pending` on purpose (a credit sale or a tracked product the feed holds while its switch is off),
 * so an old row alone does not mean the link is down. A row counts only when it was not touched since `waitingSince`
 * (a repaired or re-offered row starts again) AND nothing of the business has posted since it was last touched. A
 * credit sale and its voids and returns are never counted. Opening parts have their own business-wide alert, nothing is
 * counted while the postings wait for the opening, and time spent in that wait does not count. A posting with no store
 * (a supplier payment) is not counted: the alert is per store. An opening that posts says nothing about the rows that
 * were waiting behind it, so it is not progress.
 */
import { booksOpenedAtSql, booksWaitSql } from "@data-pulse-2/db";
import type { PoolClient } from "pg";

import { salesRelationSql } from "../sales";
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
        AND s.created_at < $2 AND s.updated_at < $2
        AND COALESCE(${booksOpenedAtSql("$1::uuid")}, s.created_at) < $2
        AND NOT ${booksWaitSql("$1::uuid")}
        AND NOT EXISTS (SELECT 1 FROM erpnext_posting_status p
                         WHERE p.tenant_id = $1 AND p.posted_at IS NOT NULL AND p.posted_at > s.updated_at
                           AND p.kind NOT IN ('opening_stock', 'opening_ledger'))
        AND NOT EXISTS (SELECT 1 FROM ${salesRelationSql("sa")}
                         WHERE sa.tenant_id = $1 AND sa.id = s.sale_id AND sa.responsibility_count > 0)
      GROUP BY s.store_id
      ORDER BY s.store_id`,
    [tenantId, waitingSince],
  );
  return r.rows.map((row) => ({ storeId: row.store_id, failureCount: row.failure_count }));
}
