/**
 * Pricing projection — RTV-20 B3 (spec 044 §14.5).
 *
 * `pricing_projection_error_total{reason}` counts stretches of a store pricing projection
 * that the resolver answered with an error and that tills therefore see as a gap.
 * `reason` is `overlap_violation` or `ambiguous_zone_membership`: two values. A tenant,
 * store or product label would be a cardinality and §XIV hazard; the log line names them.
 */
export const METRIC_LABELS: Readonly<Record<string, readonly string[]>> = {
  pricing_projection_error_total: ["reason"],
};
