/**
 * When a later count has settled a late event of an approved Count Session (Jira RTV-43; `count_late_event_findings`).
 *
 * The approved count was wrong about the event, in Retail Tower, in ERPNext or in both, and both can then show the same
 * wrong figure. A later count puts both right when it knew the event at its submit, its line was not refused, and ERPNext
 * took the counted quantity (`countSettled`).
 */
import type { PoolClient } from "pg";

import { countSettled, REFUSED_IS_CLOSED, visibleIn } from "./settled-by-count";

/**
 * `f` a finding: the count `s` knew its event at submit.
 *
 * A sale line without a movement says nothing in a snapshot. A sale that a count learned of after its cut made it skip the
 * product (RTV-37), so a line that was sent knew the sale only if it was processed by the cut.
 */
const KNOWN_AT_SUBMIT = `CASE WHEN f.effect_id IS NOT NULL
  THEN EXISTS (SELECT 1 FROM stock_movements mv
                WHERE mv.id = f.effect_id AND ${visibleIn("COALESCE(s.submit_snapshot, s.cut_snapshot)", "s.cut_at")})
  ELSE EXISTS (SELECT 1 FROM sale_lines sl JOIN sales sold ON sold.id = sl.sale_id
                WHERE sl.id = f.sale_line_id AND sold.processed_at <= s.cut_at AND sold.occurred_at <= s.cut_at)
  END`;

/**
 * A sale or void of the product, or a return of it, that the count `s` knew, that has no movement here, and that ERPNext
 * had not booked when it answered the line `cl`. `earlierMovementOpen` cannot see it. After a "no change" answer ERPNext
 * still books it. One that ERPNext refused for good books nothing. A sale gets its work item shortly after it is processed,
 * and a void or return after its sale's own, so a missing one counts as open. Not for one from before the finding's own
 * count, which may be older than posting itself, nor for a void or return of a sale from then that has no work item: it
 * never gets one. A return that posts only once its refund is paid out counts from then on.
 *
 * Known limit: a work item that the outbox gave up creating keeps the finding open for "no change" answers. A count that
 * ERPNext answers with a document settles it, and so does creating the work item.
 */
const UNRECORDED_SALE_OPEN = `EXISTS (
  SELECT 1
    FROM sale_lines ol
    JOIN sales os ON os.id = ol.sale_id
    CROSS JOIN LATERAL (
      SELECT os.id AS ref, os.occurred_at AS happened_at, os.occurred_at AS posts_from
      UNION ALL SELECT v.id, v.voided_at, v.voided_at FROM sale_voids v WHERE v.sale_id = os.id
      UNION ALL SELECT r.id, r.returned_at,
                       CASE WHEN r.posting_deferred THEN (SELECT e.recorded_at FROM refund_executions e WHERE e.return_id = r.id AND e.settles_return)
                            ELSE r.returned_at END
                  FROM sale_returns r JOIN sale_return_lines rl ON rl.return_id = r.id
                 WHERE r.sale_id = os.id AND rl.sale_line_id = ol.id) ev
    JOIN count_sessions found ON found.id = f.session_id
    LEFT JOIN erpnext_posting_status op ON op.tenant_id = f.tenant_id AND op.source_ref_id = ev.ref
   WHERE ol.tenant_id = f.tenant_id AND ol.store_id = f.store_id AND ol.tenant_product_ref = f.tenant_product_ref AND ol.quantity <> 0
     AND os.processed_at <= s.cut_at AND ev.happened_at <= s.cut_at
     AND (op.status IN ('pending', 'failed_transient')
          OR (op.status = 'posted' AND op.posted_at > cl.resulted_at)
          OR (op.id IS NULL AND ev.posts_from IS NOT NULL
              AND (os.processed_at > found.cut_at
                   OR (ev.ref <> os.id AND ev.posts_from > found.cut_at
                       AND EXISTS (SELECT 1 FROM erpnext_posting_status sp WHERE sp.tenant_id = f.tenant_id AND sp.source_ref_id = os.id)))))
     AND NOT EXISTS (SELECT 1 FROM stock_movements mv
                      WHERE mv.tenant_id = f.tenant_id AND mv.event_type IN ('sale', 'sale_void', 'sale_return') AND mv.event_ref_id = ev.ref AND mv.tenant_product_ref = f.tenant_product_ref))`;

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
     AND (cl.result = 'adjusted' OR NOT ${UNRECORDED_SALE_OPEN})
     AND ${countSettled("a.activated_at", REFUSED_IS_CLOSED)}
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
