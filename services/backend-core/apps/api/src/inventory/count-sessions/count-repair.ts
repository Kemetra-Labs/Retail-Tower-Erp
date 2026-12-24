/**
 * What ERPNext is still owed for a counted product — Jira RTV-32. A hand movement (a write-off, a manual increase, an old
 * count) has no ERPNext posting of its own, so ERPNext never learns of it. A count sends an absolute quantity, which
 * settles all of it at once: this file finds those effects. Whether the count really settled them is decided at the answer
 * (`hasEarlierMovementOpen`).
 *
 * Sales, voids, returns, purchases and shipment transfers have their own ERPNext posting and are never settled here.
 */
import {
  hasUnsettledLateEvent,
  IS_SHIPMENT_LEG,
  latestAnchorActivatedAt,
  notInAnchor,
  openDivergenceReadAt,
  readSwitchDifferences,
  settledByCountSince,
  visibleIn,
  type SwitchDifference,
} from '@data-pulse-2/db';
import type { PoolClient } from 'pg';

import type { SessionRow } from './count-session.store';

export interface OwedToErp {
  /** The hand effects this count includes and ERPNext has not booked. */
  readonly handEffectIds: readonly string[];
  /** Their signed sum, exact decimal text. */
  readonly handQuantity: string;
  /** The latest reconciliation found ERPNext wrong, after the last count that ERPNext accepted for the product. */
  readonly openDivergence: boolean;
  /** RTV-40: the product already differed when sale effects were switched on, and no count has settled that; null otherwise. */
  readonly switchDifference: SwitchDifference | null;
  /** RTV-43: a late event of an earlier count that nothing has settled: both systems can show the same wrong figure. */
  readonly lateEvent: boolean;
}

export const NOTHING_OWED: OwedToErp = { handEffectIds: [], handQuantity: '0', openDivergence: false, switchDifference: null, lateEvent: false };

/** True when ERPNext is known to miss something, so the line is sent even if it agrees with Retail Tower (G6-2). */
export const isOwed = (o: OwedToErp): boolean =>
  o.handEffectIds.length > 0 || o.openDivergence || o.switchDifference !== null || o.lateEvent;

export type SwitchDifferences = ReadonlyMap<string, SwitchDifference>;

/** The switch differences this session's counts would settle, read once for all its lines; none once approved (it is sent then). */
export async function switchDifferencesOf(client: PoolClient, session: SessionRow, productIds: readonly string[]): Promise<SwitchDifferences> {
  return session.approved_at === null ? await readSwitchDifferences(client, session.store_id, productIds) : new Map();
}

/**
 * The effects are read once, with the figures the approver sees, and exactly these ids are linked to the work item: a
 * back-dated movement that commits in between is not settled by mistake.
 */
export async function readOwedToErp(
  client: PoolClient,
  session: SessionRow & { readonly cut_at: Date },
  productId: string,
  switchDifference: SwitchDifference | null,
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
  return {
    handEffectIds: row?.ids ?? [],
    handQuantity: row?.quantity ?? '0',
    openDivergence: await hasOpenDivergence(client, session.store_id, productId),
    switchDifference,
    lateEvent: await hasUnsettledLateEvent(client, session.store_id, productId),
  };
}

/** The latest reconciliation found ERPNext wrong, and no count that ERPNext answered since its stock was read put it right. */
async function hasOpenDivergence(client: PoolClient, storeId: string, productId: string): Promise<boolean> {
  const readAt = await openDivergenceReadAt(client, storeId, productId);
  return readAt !== null && !(await settledByCountSince(client, storeId, productId, readAt));
}
