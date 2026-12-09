/**
 * Sale line manual discount, approver not verified at capture (owner decision 2026-12-09, security audit,
 * "accept and flag"). Increments once per discounted line of a first capture whose approver failed the
 * standing check: `reason` is the closed set {inactive_membership, not_manager, no_store_access} and
 * `authority_source` the till's closed claim {cashier_approval, manager_session}. The sale is captured
 * regardless. NEVER a tenant, store, sale, line, user or amount label: those are on the `sale_lines` row, and
 * are a cardinality + §XIV hazard.
 */
export const METRIC_LABELS: Readonly<Record<string, readonly string[]>> = {
  sale_discount_approver_unverified_total: ["reason", "authority_source"],
};
