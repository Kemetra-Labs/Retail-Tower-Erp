/**
 * Which stock movements the Inventory Anchor holds, and when a stock count has settled what differed at the switch
 * (Jira RTV-40). SQL text only, shared by the positions, the operator reports, the Count Session's answer and its review.
 *
 * On hand is the sum of every movement; the position is the anchor (what ERPNext held at the switch) plus the movements
 * since. They differ by one fixed number per product, the switch difference: goods moved or sold before the switch, or
 * opening stock that only ERPNext knew. A count that ERPNext answered after the switch puts both sides at what was
 * counted, so from then on the position is simply on hand.
 */

/**
 * The movements an anchor does not cover. Sale, void and return effects exist
 * only once the flag is ON, so they are all counted: a writer that began before
 * activation and waited on the settings lock writes them with a
 * transaction-start received_at EARLIER than activated_at. The watermark only
 * selects the other movements. Expects `mv` (stock_movements) and `anchor`.
 */
export const SINCE_ANCHOR = `(mv.event_type IN ('sale', 'sale_void', 'sale_return') OR mv.received_at >= anchor.activated_at)`;

/** A transfer leg `mv` with a shipment behind it posts by itself; an old instant-transfer leg (RT-1550) never does. */
export const IS_SHIPMENT_LEG = `(mv.event_type = 'transfer' AND EXISTS (
    SELECT 1 FROM shipment_transfers st WHERE st.tenant_id = mv.tenant_id AND st.id = mv.transfer_group_id))`;

/** `mv` was known to `snapshot`; for a session cut before 0146 (no snapshot) `received_at` decides. */
export const visibleIn = (snapshot: string, cutAt: string): string =>
  `(CASE WHEN ${snapshot} IS NULL THEN mv.received_at <= ${cutAt} ELSE pg_visible_in_snapshot(mv.writer_xid, ${snapshot}) END)`;

/** The store's latest Inventory Anchor, activated at `activatedAt` (null without one), does not already hold `mv`. */
export const notInAnchor = (activatedAt: string): string =>
  `(${activatedAt} IS NULL OR EXISTS (SELECT 1 FROM (SELECT ${activatedAt} AS activated_at) anchor WHERE ${SINCE_ANCHOR}))`;

/** The integration states of a movement that ERPNext never has to book. */
const STILL_OPEN_WHEN_REFUSED = `'external', 'erp_neutral', 'erp_absorbed'`;

/**
 * The same, with a movement whose document ERPNext refused for good (RTV-43): it books nothing, so it must not hold a
 * product open for ever. This is judged now, not at the answer: posting it again after all opens the product again.
 */
export const REFUSED_IS_CLOSED = `${STILL_OPEN_WHEN_REFUSED}, 'rejected'`;

/**
 * A hand movement `mv` (effect `ei`) still linked to its own write-off posting (RTV-32). Once a count takes it over, the
 * link names the count's chunk instead.
 */
export const IS_POSTED_WRITE_OFF = `(mv.event_type = 'adjustment' AND EXISTS (
    SELECT 1 FROM erpnext_posting_status wop WHERE wop.id = ei.posting_status_id AND wop.kind = 'stock_write_off'))`;

/**
 * A posted write-off `mv` (effect `ei`) inside a count ERPNext took ('adjusted'): it is in ERPNext already, whatever its
 * own posting was told since (RTV-32).
 */
export const IS_WRITE_OFF_ALREADY_COUNTED = `(${IS_POSTED_WRITE_OFF} AND EXISTS (
    SELECT 1 FROM count_sessions s
      JOIN erpnext_posting_status p ON p.tenant_id = s.tenant_id AND p.count_session_id = s.id
      JOIN count_posting_lines cl ON cl.intent_id = p.id
     WHERE cl.result = 'adjusted' AND cl.tenant_product_ref = mv.tenant_product_ref AND s.store_id = mv.store_id
       AND mv.occurred_at <= s.cut_at
       AND ${visibleIn("COALESCE(s.submit_snapshot, s.cut_snapshot)", "s.cut_at")}))`;

/**
 * ERPNext books the movement `mv` (with its effect `ei`) from a document of its own. A purchase that is `not_posted` was
 * recorded while posting was off: it never posts.
 */
export const POSTS_ITSELF = `(mv.event_type IN ('sale', 'sale_void', 'sale_return')
          OR (mv.event_type IN ('purchase_receipt', 'purchase_return') AND ei.state <> 'not_posted')
          OR ${IS_SHIPMENT_LEG}
          OR ${IS_POSTED_WRITE_OFF})`;

/**
 * ERPNext still had to book an earlier movement of `product` that the count `s` (count_sessions) included. ERPNext makes no
 * document for a "no change" answer, so nothing absorbs that movement: it lowers or raises the stock later, and that answer
 * settled nothing. A movement that reached Retail Tower after the submit is not in the count and does not matter.
 *
 * Every movement with its own posting counts, with or without a work item (a sale gets its work item after it is stored),
 * unless ERPNext had booked it at approval.
 *
 * Everything it reads is fixed once the count is approved (the snapshot, the cut, the approval, and whether ERPNext had
 * booked the movement by then), so it gives the same result at the answer and at any time after it (RTV-40). The one
 * exception is `REFUSED_IS_CLOSED`.
 */
export const earlierMovementOpen = (product: string, anchorActivatedAt: string, closed: string = STILL_OPEN_WHEN_REFUSED): string => `EXISTS (
  SELECT 1
    FROM stock_movements mv
    LEFT JOIN inventory_effect_integration ei ON ei.effect_id = mv.id
   WHERE mv.tenant_id = s.tenant_id AND mv.store_id = s.store_id AND mv.tenant_product_ref = ${product}
     AND ${POSTS_ITSELF}
     AND mv.occurred_at <= s.cut_at
     AND ${visibleIn("COALESCE(s.submit_snapshot, s.cut_snapshot)", "s.cut_at")}
     AND COALESCE(ei.state, 'not_posted') NOT IN (${closed})
     AND (ei.state IS DISTINCT FROM 'confirmed' OR ei.erp_confirmed_at > s.approved_at)
     AND ${notInAnchor(anchorActivatedAt)})`;

/** The answered count line `cl` of the count `s` put ERPNext at what was counted: a document, or "no change" with nothing open. */
export const countSettled = (anchorActivatedAt: string, closed?: string): string =>
  `(cl.result = 'adjusted' OR (cl.result = 'verified_noop' AND NOT ${earlierMovementOpen("cl.tenant_product_ref", anchorActivatedAt, closed)}))`;

/**
 * CTE bodies (no WITH). They expect `anchor` (id, store_id, activated_at) and `moves` (store_id, product, total), and give:
 *   - `legacy`: on hand, the raw sum of every movement;
 *   - `differs`: the products whose on hand is not anchor plus `moves`, with that difference;
 *   - `settled`: those of them a count has settled, and when ERPNext last answered such a count. A count cut before the
 *     anchor settles nothing (its approval is refused, `wasCutBeforeAnchor`).
 * `products` is SQL that narrows them to a list of products (a uuid[] parameter, null for all).
 */
export const switchDifferenceCtes = (products: string): string => `
legacy AS (
  SELECT sm.store_id, sm.tenant_product_ref AS product, sum(sm.quantity) AS on_hand, min(sm.stocking_unit) AS unit
    FROM anchor JOIN stock_movements sm ON sm.store_id = anchor.store_id
   WHERE sm.tenant_product_ref IS NOT NULL AND (${products} IS NULL OR sm.tenant_product_ref = ANY(${products}))
   GROUP BY sm.store_id, sm.tenant_product_ref
),
differs AS (
  SELECT k.store_id, k.product, sum(k.quantity) AS difference
    FROM (SELECT store_id, product, on_hand AS quantity FROM legacy
          UNION ALL SELECT store_id, product, -total FROM moves
          UNION ALL SELECT anchor.store_id, l.tenant_product_ref, -l.quantity
                      FROM anchor JOIN inventory_anchor_lines l ON l.anchor_id = anchor.id
                     WHERE ${products} IS NULL OR l.tenant_product_ref = ANY(${products})) k
   GROUP BY k.store_id, k.product
  HAVING sum(k.quantity) <> 0
),
-- Read by session, once: count_posting_lines has no index that leads with the product.
answers AS MATERIALIZED (
  SELECT s.id AS session_id, anchor.activated_at, cl.tenant_product_ref, cl.result, cl.resulted_at
    FROM anchor
    JOIN count_sessions s ON s.store_id = anchor.store_id AND s.cut_at >= anchor.activated_at
    JOIN erpnext_posting_status p ON p.tenant_id = s.tenant_id AND p.count_session_id = s.id
    JOIN count_posting_lines cl ON cl.intent_id = p.id
   WHERE cl.result IN ('adjusted', 'verified_noop')
     AND (${products} IS NULL OR cl.tenant_product_ref = ANY(${products}))
),
settled AS (
  SELECT d.store_id, d.product, max(cl.resulted_at) AS settled_at
    FROM differs d
    JOIN answers cl ON cl.tenant_product_ref = d.product
    JOIN count_sessions s ON s.id = cl.session_id AND s.store_id = d.store_id
   WHERE ${countSettled("cl.activated_at")}
   GROUP BY d.store_id, d.product
)`;
