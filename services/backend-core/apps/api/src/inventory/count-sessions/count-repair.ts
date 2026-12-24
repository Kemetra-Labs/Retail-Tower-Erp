/**
 * What ERPNext is still owed for a counted product — Jira RTV-32. A hand movement (a write-off, a manual increase, an old
 * count) has no ERPNext posting of its own, so ERPNext never learns of it. A count sends an absolute quantity, which
 * settles all of it at once: this file finds those effects, and decides at the answer whether the count really settled them.
 *
 * Sales, voids, returns, purchases and shipment transfers have their own ERPNext posting and are never settled here.
 */
import { SINCE_ANCHOR, anyWorkItemOfStore, latestAnchorActivatedAt, openDivergenceReadAt } from '@data-pulse-2/db';
import type { PoolClient } from 'pg';

import type { SessionRow } from './count-session.store';

/** A transfer leg with a shipment behind it posts by itself; an old instant-transfer leg (RT-1550) never does. */
const IS_SHIPMENT_LEG = `(mv.event_type = 'transfer' AND EXISTS (
    SELECT 1 FROM shipment_transfers st WHERE st.tenant_id = mv.tenant_id AND st.id = mv.transfer_group_id))`;

/** `mv` was known to `snapshot`; for a session cut before 0146 (no snapshot) `received_at` decides. */
const visibleIn = (snapshot: string, cutAt: string): string =>
  `(CASE WHEN ${snapshot} IS NULL THEN mv.received_at <= ${cutAt} ELSE pg_visible_in_snapshot(mv.writer_xid, ${snapshot}) END)`;

/** The store's latest Inventory Anchor, activated at `activatedAt` (null without one), does not already hold `mv`. */
const notInAnchor = (activatedAt: string): string =>
  `(${activatedAt} IS NULL OR EXISTS (SELECT 1 FROM (SELECT ${activatedAt} AS activated_at) anchor WHERE ${SINCE_ANCHOR}))`;

export interface OwedToErp {
  /** The hand effects this count includes and ERPNext has not booked. */
  readonly handEffectIds: readonly string[];
  /** Their signed sum, exact decimal text. */
  readonly handQuantity: string;
  /** The latest reconciliation found ERPNext wrong, after the last count that ERPNext accepted for the product. */
  readonly openDivergence: boolean;
}

export const NOTHING_OWED: OwedToErp = { handEffectIds: [], handQuantity: '0', openDivergence: false };

/** True when ERPNext is known to miss something, so the line is sent even if it agrees with Retail Tower (G6-2). */
export const isOwed = (o: OwedToErp): boolean => o.handEffectIds.length > 0 || o.openDivergence;

/**
 * The effects are read once, with the figures the approver sees, and exactly these ids are linked to the work item: a
 * back-dated movement that commits in between is not settled by mistake.
 */
export async function readOwedToErp(
  client: PoolClient,
  session: SessionRow & { readonly cut_at: Date },
  productId: string,
): Promise<OwedToErp> {
  const hand = await client.query<{ ids: string[] | null; quantity: string }>(
    `SELECT array_agg(mv.id ORDER BY mv.id) AS ids, COALESCE(sum(mv.quantity), 0)::text AS quantity
       FROM stock_movements mv
       JOIN inventory_effect_integration ei ON ei.effect_id = mv.id
      WHERE mv.store_id = $1 AND mv.tenant_product_ref = $2 AND mv.origin = 'retail'
        AND (mv.event_type IS NULL OR mv.event_type IN ('adjustment', 'count') OR (mv.event_type = 'transfer' AND NOT ${IS_SHIPMENT_LEG}))
        AND (ei.state = 'not_posted' OR (ei.state IN ('rejected', 'reconciliation_required')
             AND EXISTS (SELECT 1 FROM count_posting_lines l WHERE l.intent_id = ei.posting_status_id)))
        AND ${visibleIn('$3::pg_snapshot', '$4::timestamptz')}
        AND ${notInAnchor('$5::timestamptz')}`,
    [session.store_id, productId, session.cut_snapshot, session.cut_at, await latestAnchorActivatedAt(client, session.store_id)],
  );
  const row = hand.rows[0];
  return { handEffectIds: row?.ids ?? [], handQuantity: row?.quantity ?? '0', openDivergence: await hasOpenDivergence(client, session.store_id, productId) };
}

/** The latest reconciliation found ERPNext wrong, and no count that ERPNext accepted since its stock was read put it right. */
async function hasOpenDivergence(client: PoolClient, storeId: string, productId: string): Promise<boolean> {
  const readAt = await openDivergenceReadAt(client, storeId, productId);
  if (readAt === null) return false;
  const settled = await client.query<{ intent_id: string }>(
    `SELECT DISTINCT intent_id FROM count_posting_lines
      WHERE tenant_product_ref = $1 AND result IN ('adjusted', 'verified_noop') AND resulted_at >= $2::timestamptz`,
    [productId, readAt],
  );
  return !(await anyWorkItemOfStore(client, settled.rows.map((r) => r.intent_id), storeId));
}

/**
 * At a "no change" answer: does ERPNext still have to book an earlier movement the count included? ERPNext makes no
 * document for "no change", so nothing absorbs that movement: it will lower or raise the stock later, and what the count
 * found is then still owed. A movement that reached Retail Tower after the submit is not in the count and does not matter.
 *
 * Every movement with its own posting counts, with or without a work item (a sale gets its work item after it is stored),
 * unless ERPNext had booked it at approval. A purchase that is `not_posted` was recorded while posting was off: it never posts.
 */
export async function hasEarlierMovementOpen(client: PoolClient, sessionId: string, productId: string): Promise<boolean> {
  const session = await client.query<{ store_id: string }>(`SELECT store_id FROM count_sessions WHERE id = $1`, [sessionId]);
  const storeId = session.rows[0]?.store_id;
  if (storeId === undefined) return false;
  const r = await client.query<{ open: boolean }>(
    `SELECT EXISTS (
       SELECT 1
         FROM count_sessions s
         JOIN stock_movements mv ON mv.store_id = s.store_id AND mv.tenant_product_ref = $2
         LEFT JOIN inventory_effect_integration ei ON ei.effect_id = mv.id
        WHERE s.id = $1
          AND (mv.event_type IN ('sale', 'sale_void', 'sale_return')
               OR (mv.event_type IN ('purchase_receipt', 'purchase_return') AND ei.state <> 'not_posted')
               OR ${IS_SHIPMENT_LEG})
          AND mv.occurred_at <= s.cut_at
          AND ${visibleIn('COALESCE(s.submit_snapshot, s.cut_snapshot)', 's.cut_at')}
          AND COALESCE(ei.state, 'not_posted') NOT IN ('external', 'erp_neutral', 'erp_absorbed')
          AND (ei.state IS DISTINCT FROM 'confirmed' OR ei.erp_confirmed_at > s.approved_at)
          AND ${notInAnchor('$3::timestamptz')}) AS open`,
    [sessionId, productId, await latestAnchorActivatedAt(client, storeId)],
  );
  return r.rows[0]?.open === true;
}
