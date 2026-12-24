/**
 * What a Count Session needs to know from the ERPNext side (Jira RTV-32): its own `inventory_count` work items, and what
 * ERPNext is known to hold for a store's product (the Inventory Anchor, the latest balance report, the latest stock
 * reconciliation). It lives here, next to the anchor reads, because the api's `inventory` module may not import `erp-sync`
 * (erp-sync imports inventory).
 *
 * Read-only: it runs on the caller's client, in its transaction and tenant context (RLS). Times are returned as the
 * database's own text, which keeps the microseconds a JS date would drop.
 */
import type { PoolClient } from "pg";

import { countSettled, earlierMovementOpen } from "./settled-by-count";

/**
 * A reconciliation result `res` that shows no fault in ERPNext's book for a count to put right: only the old difference from
 * the switch (RTV-40), or movements a count already took in while both sides hold the same quantity (RTV-41).
 */
export const NO_BOOK_FAULT = `COALESCE(res.detail->'reasons' = '["not_settled_since_switch"]'::jsonb
  OR (res.detail->'reasons' = '["pending_covered_by_count"]'::jsonb
      AND (res.detail->>'erpnext_bin')::numeric = (res.detail->>'legacy_on_hand')::numeric), false)`;

export interface UnansweredCountWorkItem {
  readonly intentId: string;
  readonly sessionId: string;
}

/**
 * The count work items of one store (or of the whole tenant) that wait for ERPNext: neither answered nor given up on (a work
 * item that ran out of retries is given up on). A caller that also reads session
 * states must read those FIRST: an approval that commits in between then shows up here instead of in neither read.
 */
export async function unansweredCountWorkItems(
  client: PoolClient,
  scope: { readonly tenantId: string } | { readonly storeId: string },
): Promise<UnansweredCountWorkItem[]> {
  const [column, id] = "storeId" in scope ? ["store_id", scope.storeId] : ["tenant_id", scope.tenantId];
  const r = await client.query<{ id: string; count_session_id: string }>(
    `SELECT id, count_session_id FROM erpnext_posting_status
      WHERE ${column} = $1 AND kind = 'inventory_count' AND count_session_id IS NOT NULL -- the condition of the count index
        AND status IN ('pending', 'failed_transient')
      ORDER BY id`,
    [id],
  );
  return r.rows.map((row) => ({ intentId: row.id, sessionId: row.count_session_id }));
}

/** The code the Connector's message starts with when the site's time zone changed after a count's approval (RTV-70). */
export const SITE_TIMEZONE_CHANGED = "site_timezone_changed";

/** True when ERPNext's side refused a document of the count because the site's time zone changed after its approval. */
export async function wasRefusedForSiteZone(client: PoolClient, sessionId: string): Promise<boolean> {
  const r = await client.query<{ refused: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM erpnext_posting_status
                     WHERE count_session_id = $1 AND kind = 'inventory_count' AND status = 'permanently_rejected'
                       AND starts_with(rejection_message, $2 || ':')) AS refused`,
    [sessionId, SITE_TIMEZONE_CHANGED],
  );
  return r.rows[0]?.refused === true;
}

interface CountLineRefusal {
  readonly productId: string;
  readonly code: string | null;
  /** As the Connector sent it: business data, to be cleaned before it is shown, and never logged. */
  readonly rejectionMessage: string | null;
}

/** RTV-43: the lines of a count that ERPNext refused, by themselves or with a document that was given up on whole. */
export async function countLineRefusals(client: PoolClient, sessionId: string): Promise<CountLineRefusal[]> {
  const r = await client.query<CountLineRefusal>(
    `SELECT l.tenant_product_ref AS "productId",
            CASE WHEN l.result = 'rejected' THEN l.refusal_code ELSE p.rejection_category END AS code,
            CASE WHEN l.result = 'rejected' THEN l.refusal_message ELSE p.rejection_message END AS "rejectionMessage"
       FROM erpnext_posting_status p
       JOIN count_posting_lines l ON l.intent_id = p.id
      WHERE p.count_session_id = $1 AND p.kind = 'inventory_count'
        AND (l.result = 'rejected' OR (l.result IS NULL AND p.status = 'permanently_rejected'))`,
    [sessionId],
  );
  return r.rows;
}

/** True when a count of the product that ERPNext answered at or after `since` (database text) settled it. */
export async function settledByCountSince(client: PoolClient, storeId: string, productId: string, since: string): Promise<boolean> {
  const r = await client.query<{ settled: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM count_posting_lines cl
         JOIN erpnext_posting_status p ON p.id = cl.intent_id
         JOIN count_sessions s ON s.id = p.count_session_id
        WHERE p.store_id = $1 AND cl.tenant_product_ref = $2 AND cl.resulted_at >= $3::timestamptz
          AND ${countSettled("$4::timestamptz")}) AS settled`,
    [storeId, productId, since, await latestAnchorActivatedAt(client, storeId)],
  );
  return r.rows[0]?.settled === true;
}

/** True when `earlierMovementOpen` holds for a product of a count. */
export async function hasEarlierMovementOpen(client: PoolClient, sessionId: string, productId: string): Promise<boolean> {
  const r = await client.query<{ open: boolean }>(
    `SELECT ${earlierMovementOpen("$2", "a.activated_at")} AS open
       FROM count_sessions s
       LEFT JOIN LATERAL (SELECT activated_at FROM inventory_anchors WHERE store_id = s.store_id ORDER BY generation DESC LIMIT 1) a ON true
      WHERE s.id = $1`,
    [sessionId, productId],
  );
  return r.rows[0]?.open === true;
}

/** The count was cut before the store's latest Inventory Anchor: what it expected and what the anchor holds do not fit together. */
export async function wasCutBeforeAnchor(client: PoolClient, sessionId: string): Promise<boolean> {
  const r = await client.query<{ before: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM count_sessions s JOIN inventory_anchors a ON a.store_id = s.store_id
                     WHERE s.id = $1 AND s.cut_at < a.activated_at) AS before`,
    [sessionId],
  );
  return r.rows[0]?.before === true;
}

/** When the store's latest Inventory Anchor was activated, or null when it has none. */
export async function latestAnchorActivatedAt(client: PoolClient, storeId: string): Promise<string | null> {
  const r = await client.query<{ at: string }>(
    `SELECT activated_at::text AS at FROM inventory_anchors WHERE store_id = $1 ORDER BY generation DESC LIMIT 1`,
    [storeId],
  );
  return r.rows[0]?.at ?? null;
}

/** `$1` a store: its latest completed stock run. The id only: every run's `summary` holds a whole balance report. */
const LATEST_STOCK_RUN = `(SELECT id FROM erpnext_reconciliation_run
    WHERE store_id = $1 AND kind = 'stock' AND status = 'completed'
    ORDER BY finished_at DESC NULLS LAST, id DESC LIMIT 1)`;

/**
 * When ERPNext's stock was read for the store's latest completed stock run, if that run has an open `quantity_divergence`
 * for the product that is a fault in ERPNext's book (`NO_BOOK_FAULT`); null otherwise.
 */
export async function openDivergenceReadAt(client: PoolClient, storeId: string, productId: string): Promise<string | null> {
  const r = await client.query<{ at: string }>(
    `SELECT COALESCE((run.summary->'bin_view_report'->>'readAt')::timestamptz, run.started_at)::text AS at
       FROM erpnext_reconciliation_result res
       JOIN erpnext_reconciliation_run run ON run.id = res.run_id
      WHERE res.run_id = ${LATEST_STOCK_RUN}
        AND res.source_ref_id = $2 AND res.result_state = 'open' AND res.mismatch_class = 'quantity_divergence'
        AND NOT ${NO_BOOK_FAULT}
      LIMIT 1`,
    [storeId, productId],
  );
  return r.rows[0]?.at ?? null;
}

/**
 * When ERPNext's stock was read for the store's latest completed stock run, if that run leaves open what ERPNext holds of
 * the product: its book is not the expected one, under any class (a negative balance, say), or it reported no entry at all.
 * Null otherwise. It never decides what a count sends (`openDivergenceReadAt` does), only whether the change can be told.
 */
export async function doubtfulBookReadAt(client: PoolClient, storeId: string, productId: string): Promise<string | null> {
  const r = await client.query<{ at: string }>(
    `SELECT COALESCE((run.summary->'bin_view_report'->>'readAt')::timestamptz, run.started_at)::text AS at
       FROM erpnext_reconciliation_result res
       JOIN erpnext_reconciliation_run run ON run.id = res.run_id
      WHERE res.run_id = ${LATEST_STOCK_RUN}
        AND res.source_ref_id = $2 AND res.result_state = 'open'
        AND (res.mismatch_class = 'dp2_only' OR COALESCE(res.detail->'reasons' ? 'erp_book_differs', false))
      LIMIT 1`,
    [storeId, productId],
  );
  return r.rows[0]?.at ?? null;
}

/**
 * ERPNext held a positive quantity of the product: in one of the store's Inventory Anchors or in the balance report of its
 * latest completed stock run. "No" can be wrong (that run may carry no report); it is never a guess the other way.
 */
export async function hasHeldErpStock(client: PoolClient, storeId: string, productId: string): Promise<boolean> {
  const r = await client.query<{ held: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM inventory_anchor_lines l JOIN inventory_anchors a ON a.id = l.anchor_id
                     WHERE a.store_id = $1 AND l.tenant_product_ref = $2 AND l.quantity > 0)
         OR EXISTS (SELECT 1 FROM erpnext_reconciliation_run r
                     CROSS JOIN LATERAL jsonb_array_elements(
                       CASE WHEN jsonb_typeof(r.summary->'bin_view_report'->'entries') = 'array'
                            THEN r.summary->'bin_view_report'->'entries' ELSE '[]'::jsonb END) AS e(value)
                     JOIN erpnext_item_map m
                       ON m.erpnext_item_ref = COALESCE(e.value->'erpnextItemRef'->>'name', e.value->>'erpnextItemRef')
                    WHERE r.id = ${LATEST_STOCK_RUN}
                      AND m.tenant_product_id = $2 AND m.state = 'confirmed' AND m.retired_at IS NULL
                      AND (e.value->>'quantity')::numeric > 0) AS held`,
    [storeId, productId],
  );
  return r.rows[0]?.held === true;
}
