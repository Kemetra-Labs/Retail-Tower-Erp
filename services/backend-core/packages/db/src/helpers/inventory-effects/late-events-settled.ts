/**
 * When a later count has settled a late event of an approved Count Session (Jira RTV-43; `count_late_event_findings`).
 *
 * The approved count was wrong about the event, in Retail Tower, in ERPNext or in both, and both can then show the same
 * wrong figure. A later count puts both right when it knew the event at its submit, its line was not refused, and ERPNext
 * took the counted quantity (`countSettled`).
 */
import type { PoolClient } from "pg";

import { countSettled } from "./settled-by-count";

/**
 * `f` a finding: the count line `cl` of the count `s` knew its event at submit.
 *
 * A sale line without a movement says nothing in a snapshot. A sale that a count learned of after its cut made it skip the
 * product (RTV-37), so a line that was sent knew the sale only if it was processed by the cut. ERPNext books such a sale by
 * itself: after a "no change" answer it still lowers the stock, unless it was booked by then or refused for good.
 */
const KNOWN_AT_SUBMIT = `CASE WHEN f.effect_id IS NOT NULL
  THEN EXISTS (SELECT 1 FROM stock_movements late
                WHERE late.id = f.effect_id
                  AND pg_visible_in_snapshot(late.writer_xid, COALESCE(s.submit_snapshot, s.cut_snapshot)))
  ELSE EXISTS (SELECT 1 FROM sale_lines sl JOIN sales sold ON sold.id = sl.sale_id
                WHERE sl.id = f.sale_line_id AND sold.processed_at <= s.cut_at AND sold.occurred_at <= s.cut_at
                  AND (cl.result = 'adjusted'
                       OR EXISTS (SELECT 1 FROM erpnext_posting_status own
                                   WHERE own.tenant_id = f.tenant_id AND own.kind = 'sale_post' AND own.source_ref_id = sold.id
                                     AND (own.status = 'permanently_rejected'
                                          OR (own.status = 'posted' AND own.posted_at <= cl.resulted_at)))))
  END`;

/** The first count that settled the finding `f`, as a lateral join `settled(session_id)`. */
const SETTLED_BY = `LATERAL (
  SELECT s.id AS session_id
    FROM count_sessions s
    JOIN erpnext_posting_status p ON p.tenant_id = s.tenant_id AND p.count_session_id = s.id
    JOIN count_posting_lines cl ON cl.intent_id = p.id AND cl.tenant_product_ref = f.tenant_product_ref
    LEFT JOIN LATERAL (SELECT activated_at FROM inventory_anchors WHERE store_id = s.store_id
                        ORDER BY generation DESC LIMIT 1) a ON true
   WHERE s.tenant_id = f.tenant_id AND s.store_id = f.store_id AND s.id <> f.session_id
     AND cl.result IN ('adjusted', 'verified_noop')
     AND ${KNOWN_AT_SUBMIT}
     AND ${countSettled("a.activated_at")}
   ORDER BY cl.resulted_at, s.id LIMIT 1) settled`;

/** By finding id: the later count that settled it. A finding that is not in the map is not settled by a count. */
export async function lateEventsSettledBy(client: PoolClient, findingIds: readonly string[]): Promise<Map<string, string>> {
  if (findingIds.length === 0) return new Map();
  const r = await client.query<{ id: string; session_id: string }>(
    `SELECT f.id, settled.session_id
       FROM count_late_event_findings f CROSS JOIN ${SETTLED_BY}
      WHERE f.id = ANY($1::uuid[])`,
    [findingIds],
  );
  return new Map(r.rows.map((x) => [x.id, x.session_id]));
}

/** The product has a late event at the store that neither a later count nor a compensation has settled. */
export async function hasUnsettledLateEvent(client: PoolClient, storeId: string, productId: string): Promise<boolean> {
  const r = await client.query<{ open: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM count_late_event_findings f LEFT JOIN ${SETTLED_BY} ON true
        WHERE f.store_id = $1 AND f.tenant_product_ref = $2 AND settled.session_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM count_late_compensations c
                           WHERE c.tenant_id = f.tenant_id AND c.late_effect_id = f.effect_id)) AS open`,
    [storeId, productId],
  );
  return r.rows[0]?.open === true;
}
