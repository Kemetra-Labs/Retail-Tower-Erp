/**
 * The tracking a posting resolution freezes for each sale line (Jira RT-451
 * S6; migration 0095; contract `erpnext-connector/posting-feed.yaml`
 * 1.10.0-draft `SaleLine.erpnextBatchRef` / `trackingMode`; RT-50 G7-9 rows 1
 * to 3, G7-11).
 *
 * Both writers of a NEW resolution version read the same facts, so the SQL
 * lives here once: the worker's freeze at intent creation (`resolved_by =
 * 'system'`) and the operator re-resolution (`'operator'`). A reversal never
 * calls it: it copies its sale's `sale_post` lineage, tracking included
 * ({@link RESOLUTION_TRACKING_COLUMNS}).
 *
 * Per line, at the moment the version is written:
 *   - `tracking_mode`: the product's Catalog Tracking Profile mode
 *     (`tenant_products.tracking_mode`), `none` | `batch` | `serial`.
 *   - `tracking_identity_id`: only for a `batch` line, the identity it was
 *     sold from. That is the captured identity of a line classified `valid`
 *     or `flagged` (G7-9 rows 1 to 3), or the identity a Tracking Resolution
 *     bound to a row-4 line (`tracking_resolution_lines`, S5). It is joined as
 *     an identity of the line's own product and tenant, the way the S4 effect
 *     writer joins it (`lineFactsSql`), so the effect and the posting name one
 *     identity. NULL for an untracked line, a serial line, and a batch line
 *     captured while tracked selling was off (comment 16269: provenance only).
 *   - `erpnext_batch_ref`: the ERPNext Batch of that identity from the edge
 *     map (`erpnext_tracking_map`, kind `batch`), read now and never
 *     recomputed when the work item is offered. NULL without an edge-map row.
 *   - `erp_hold_cause` (G7-9 row 3, "the ERP posting intent is held, never
 *     sent"): `expired` when capture recorded the line `erp_intent_held` /
 *     `expired`. Expiry was judged at the sale's business date in the store's
 *     time zone, so it is read from that finding and never re-judged later.
 *     Otherwise `edge_map_missing` when the identity has no edge-map row now.
 *     NULL for a line that is not held. `expired` wins when both apply: an
 *     edge map is repaired and re-posted, but an expired lot goes to the owner
 *     (RT-50 B1), so a repair alone must not release it.
 *
 * RTV-118: the owner releases an `expired` hold once the date has been
 * corrected in BOTH systems. Only an operator freeze that asks for it
 * ({@link resolutionTrackingSelectReleasingExpired}) drops the hold, and only
 * for a line whose batch was not expired on the sale's business date by the
 * Retail Tower date and by ERPNext's last reported date
 * ({@link expiredLineCorrectedSql}).
 *
 * A LEFT JOIN LATERAL ... ON true, so a line is never dropped: the writers'
 * INSERTs stay all-or-nothing over the sale lines.
 */

import { latestErpBatchExpiriesRelationSql } from "./inventory-effects/erp-batch-expiry";

/** The four frozen tracking columns, in INSERT order. */
export const RESOLUTION_TRACKING_COLUMNS =
  "tracking_mode, tracking_identity_id, erpnext_batch_ref, erp_hold_cause";

/**
 * A `LEFT JOIN LATERAL` producing alias `trk` with the four columns for the
 * sale line aliased `line` (a `sale_lines` row). Select them with
 * {@link resolutionTrackingSelect}.
 */
export function resolutionTrackingJoin(line: string): string {
  return `LEFT JOIN LATERAL (
      SELECT x.tracking_mode,
             x.identity_id AS tracking_identity_id,
             em.erpnext_ref AS erpnext_batch_ref,
             CASE WHEN x.identity_id IS NULL THEN NULL
                  WHEN EXISTS (
                    SELECT 1 FROM sale_line_findings f
                     WHERE f.sale_line_id = ${line}.id AND f.tenant_id = ${line}.tenant_id
                       AND f.kind = 'erp_intent_held' AND f.cause = 'expired') THEN 'expired'
                  WHEN em.erpnext_ref IS NULL THEN 'edge_map_missing'
             END AS erp_hold_cause
        FROM (SELECT tp.tracking_mode,
                     CASE WHEN tp.tracking_mode <> 'batch' THEN NULL
                          WHEN ${line}.tracking_class IN ('valid', 'flagged') THEN (
                            SELECT ti.id FROM tracking_identities ti
                             WHERE ti.id = ${line}.tracking_identity_id
                               AND ti.tenant_product_ref = ${line}.tenant_product_ref
                               AND ti.tenant_id = ${line}.tenant_id)
                          WHEN ${line}.tracking_class = 'unresolved' THEN (
                            SELECT bi.id FROM tracking_resolution_lines rl
                              JOIN tracking_identities bi
                                ON bi.id = rl.tracking_identity_id
                               AND bi.tenant_product_ref = ${line}.tenant_product_ref
                               AND bi.tenant_id = rl.tenant_id
                             WHERE rl.sale_line_id = ${line}.id AND rl.tenant_id = ${line}.tenant_id)
                     END AS identity_id
                FROM tenant_products tp
               WHERE tp.id = ${line}.tenant_product_ref) x
        LEFT JOIN erpnext_tracking_map em
          ON em.tracking_identity_id = x.identity_id AND em.kind = 'batch'
    ) trk ON true`;
}

/** The select list for {@link resolutionTrackingJoin}'s `trk`, in INSERT order. */
export const resolutionTrackingSelect =
  "trk.tracking_mode, trk.tracking_identity_id, trk.erpnext_batch_ref, trk.erp_hold_cause";

/**
 * RTV-118: a batch with expiry `date` covers a sale of `businessDate` (G7-5: sellable through the date). Without a
 * date it covers it only when the product does not require one (fail closed).
 */
function expiryCoversSql(date: string, businessDate: string, expiryRequired: string): string {
  return `COALESCE(${date} >= ${businessDate}, NOT ${expiryRequired})`;
}

/**
 * RTV-118: true when the line recorded as expired at capture was not expired on its business date by BOTH current
 * dates. ERPNext's date must be known (read by a store that still has a stock warehouse): unknown is not corrected.
 */
function expiredLineCorrectedSql(lineId: string, identityId: string, tenantParam: string): string {
  return `EXISTS (
    SELECT 1
      FROM sale_line_findings xf
      JOIN tracking_identities xi ON xi.id = ${identityId} AND xi.tenant_id = xf.tenant_id
      JOIN tenant_products xp ON xp.id = xi.tenant_product_ref
      JOIN ${latestErpBatchExpiriesRelationSql("xe", tenantParam)} ON xe.tracking_identity_id = xi.id
     WHERE xf.sale_line_id = ${lineId} AND xf.tenant_id = ${tenantParam}
       AND xf.kind = 'erp_intent_held' AND xf.cause = 'expired'
       AND ${expiryCoversSql("xi.expiry_date", "xf.business_date", "xp.expiry_required")}
       AND ${expiryCoversSql("xe.expiry_date::date", "xf.business_date", "xp.expiry_required")})`;
}

/** {@link resolutionTrackingSelect} with the `expired` hold dropped for a corrected line (RTV-118). */
export function resolutionTrackingSelectReleasingExpired(line: string, tenantParam: string): string {
  return `trk.tracking_mode, trk.tracking_identity_id, trk.erpnext_batch_ref,
                CASE WHEN trk.erp_hold_cause = 'expired'
                      AND ${expiredLineCorrectedSql(`${line}.id`, "trk.tracking_identity_id", tenantParam)}
                     THEN NULL ELSE trk.erp_hold_cause END`;
}

/**
 * RTV-118: intent $1's current version has a line recorded as expired at capture that is offered without a hold, so
 * the owner has already released it. A later re-freeze keeps the release (while the dates still cover the sale).
 */
export const EXPIRED_HOLD_WAS_RELEASED_SQL = `SELECT 1
   FROM erpnext_posting_status s
   JOIN erpnext_posting_resolution r
     ON r.intent_id = s.id AND r.resolution_version = s.current_resolution_version
   JOIN sale_line_findings f
     ON f.sale_line_id = r.sale_line_id AND f.tenant_id = r.tenant_id
    AND f.kind = 'erp_intent_held' AND f.cause = 'expired'
  WHERE s.id = $1 AND r.tracking_identity_id IS NOT NULL AND r.erp_hold_cause IS NULL
  LIMIT 1`;

/**
 * RTV-118: the expired-held lines of intents `$2::uuid[]` (their current versions), with both dates and whether each
 * covers the sale. `$1` is the tenant. `productName` comes from the Catalog, the rest from Inventory and the edge map.
 */
export const EXPIRED_HELD_LINES_SQL = `SELECT s.id::text AS intent_id, r.sale_line_id::text AS sale_line_id,
         p.name AS product_name, i.code AS batch_code,
         f.business_date::text AS business_date,
         i.expiry_date::text AS expiry_date,
         e.tracking_identity_id IS NOT NULL AS erp_expiry_known,
         e.expiry_date AS erp_expiry_date,
         ${expiryCoversSql("i.expiry_date", "f.business_date", "p.expiry_required")} AS retail_covers,
         (e.tracking_identity_id IS NOT NULL
           AND ${expiryCoversSql("e.expiry_date::date", "f.business_date", "p.expiry_required")}) AS erp_covers,
         EXISTS (
           SELECT 1 FROM erpnext_posting_resolution o
            WHERE o.intent_id = s.id AND o.resolution_version = s.current_resolution_version
              AND o.tracking_identity_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM erpnext_tracking_map om
                               WHERE om.tracking_identity_id = o.tracking_identity_id
                                 AND om.kind = 'batch')) AS batch_unlinked
    FROM erpnext_posting_status s
    JOIN erpnext_posting_resolution r
      ON r.intent_id = s.id AND r.resolution_version = s.current_resolution_version
     AND r.erp_hold_cause = 'expired'
    JOIN sale_line_findings f
      ON f.sale_line_id = r.sale_line_id AND f.tenant_id = r.tenant_id
     AND f.kind = 'erp_intent_held' AND f.cause = 'expired'
    JOIN tracking_identities i ON i.id = r.tracking_identity_id AND i.tenant_id = r.tenant_id
    JOIN tenant_products p ON p.id = i.tenant_product_ref
    LEFT JOIN ${latestErpBatchExpiriesRelationSql("e", "$1")} ON e.tracking_identity_id = i.id
   WHERE s.tenant_id = $1 AND s.id = ANY($2::uuid[])
   ORDER BY s.sequence, r.sale_line_id`;
