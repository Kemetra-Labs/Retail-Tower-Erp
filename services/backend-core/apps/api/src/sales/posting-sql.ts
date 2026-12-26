/**
 * RT-1463: the sale-table SQL that the ERP posting statements which must stay ONE statement compose (owner decisions,
 * RT-1463 comments 18321 and 18345). A single snapshot must decide both a hold and the Connector cursor (the feed
 * page, RT-418), or a write must read what it writes from (the resolution freeze, `INSERT ... SELECT`), so these
 * reads cannot be split into a port call. Sales owns the text that names its tables; the posting side composes it
 * and its statements keep their exact text (`posting-sql-frozen.unit.spec.ts`).
 *
 * The module-boundaries scanner cannot see table names inside an interpolated fragment, so every use of these
 * functions outside sales is listed, and frozen, in `test/catalog/sales/sql-fragment-inventory.unit.spec.ts`: a new use
 * fails CI until it is added there (and to RT-1463), and a removed one must leave the list (shrink-only, like the
 * baseline).
 *
 * Arguments are SQL text written by the caller as code constants (aliases, column references, `$n` placeholders),
 * never input.
 */

/** `sales <alias>`: the sale heads, for a join inside an ERP posting statement. */
export const salesRelationSql = (alias: string): string => `sales ${alias}`;

/** `sale_lines <alias>`: the sale lines, for a join inside an ERP posting statement. */
export const saleLinesRelationSql = (alias: string): string => `sale_lines ${alias}`;

/**
 * RT-418: the subquery under the feed's credit-sale hold, `NOT EXISTS (<this>)`. A sale with responsibilities is held
 * when credit posting is off, not every responsibility is visible, a payer has no ERPNext Customer link (the frozen
 * link when the intent has a resolution version, `frozenPayersLinked`, written by the posting side; the live link
 * otherwise), or the sale has a refund.
 *
 * RTV-112, its voids and returns: while credit reversal posting is off, every reversal is held, and so is a sale that
 * has a void or return. While it is on, a reversal is held unless it has its `sale_credit_reversals` row (the split of
 * cash and debt) AND its sale is already posted (`salePosted`, written by the posting side), and a sale is held only
 * for a void or return without that row.
 *
 * @param p.intent the posting-status row the hold is evaluated for (its `sale_id`, `kind`, `current_resolution_version`)
 * @param p.creditOn the "responsibilities on" flag
 * @param p.frozenPayersLinked a boolean expression: every frozen line of the intent's current version has a link
 * @param p.reversalsOn the "credit reversals on" flag (already false unless `creditOn`)
 * @param p.salePosted a boolean expression: the intent's sale is posted to ERPNext
 */
export function saleResponsibilityHoldSql(p: {
  readonly intent: string;
  readonly creditOn: string;
  readonly frozenPayersLinked: string;
  readonly reversalsOn: string;
  readonly salePosted: string;
}): string {
  return `SELECT 1 FROM sales s
                 WHERE s.id = ${p.intent}.sale_id
                   AND s.responsibility_count > 0
                   AND ((${p.intent}.kind = 'reversal'
                         AND NOT (${p.reversalsOn}
                           AND EXISTS (SELECT 1 FROM sale_credit_reversals cr
                                        WHERE cr.sale_id = s.id
                                          AND (cr.void_id = ${p.intent}.source_ref_id
                                               OR cr.return_id = ${p.intent}.source_ref_id))
                           AND ${p.salePosted}))
                        OR NOT ${p.creditOn}
                        OR (SELECT count(*) FROM sale_responsibilities sr
                             WHERE sr.sale_id = s.id) <> s.responsibility_count
                        OR NOT (CASE
                          WHEN ${p.intent}.current_resolution_version IS NOT NULL THEN ${p.frozenPayersLinked}
                          ELSE NOT EXISTS (
                            SELECT 1 FROM sale_responsibilities sr
                              JOIN payer_account p ON p.id = sr.payer_id
                             WHERE sr.sale_id = s.id
                               AND (p.external_ref IS NULL OR p.external_ref !~ '[^[:space:]]'))
                        END)
                        OR EXISTS (SELECT 1 FROM sale_refunds f WHERE f.sale_id = s.id)
                        OR (${p.intent}.kind <> 'reversal' AND (
                          EXISTS (SELECT 1 FROM sale_voids v WHERE v.sale_id = s.id
                                   AND NOT (${p.reversalsOn} AND EXISTS
                                     (SELECT 1 FROM sale_credit_reversals cv WHERE cv.void_id = v.id)))
                          OR EXISTS (SELECT 1 FROM sale_returns r WHERE r.sale_id = s.id
                                      AND NOT (${p.reversalsOn} AND EXISTS
                                        (SELECT 1 FROM sale_credit_reversals cv WHERE cv.return_id = r.id))))))`;
}

/**
 * RT-418: the ERPNext Customer link of the sale's first responsibility as it is NOW, a scalar subquery: null for a
 * sale without responsibilities. The resolution freeze stores it on every line.
 *
 * @param saleId the sale id expression (a `$n` placeholder)
 */
export const firstResponsibilityPayerRefSql = (saleId: string): string => `(SELECT p.external_ref
                   FROM sale_responsibilities sr
                   JOIN payer_account p ON p.id = sr.payer_id
                  WHERE sr.sale_id = ${saleId}
                  ORDER BY sr.sequence LIMIT 1)`;
