/**
 * Pricing shadow — RTV-19 (spec 044 §5.1, PR-11). While a tenant is still served by
 * `legacy`, the read-down compares each served row with what the Pricing resolver
 * would give at the same instant.
 *
 * `pricing_shadow_mismatch_total{class}` counts compared rows that were not `equal`.
 * `class` is one of `reason_only`, `import_lag`, `blocked_exception`, `unexplained`
 * (the equivalence classes of the import sweep): four values. A tenant, store or
 * product label would be a cardinality and §XIV hazard; the nightly sweep names them.
 *
 * `pricing_shadow_failure_total` counts shadow calls that threw. UNLABELED. A failure
 * never fails the read.
 */
export const METRIC_LABELS: Readonly<Record<string, readonly string[]>> = {
  pricing_shadow_mismatch_total: ["class"],
  pricing_shadow_failure_total: [],
};
