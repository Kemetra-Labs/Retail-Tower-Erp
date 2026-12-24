/**
 * RTV-64 — the pinned versions and closed vocabularies of the Manager Stock Ask/Explain deterministic
 * Tier-0 feature (contract `ai-manager-stock-explain.openapi.yaml` 1.0.0-draft). Explain-only: every
 * order, transfer, count and level change stays a human Console flow. Every set here mirrors a contract
 * enum; a spec cross-checks them. A sibling of Manager Sales, Ops, Catalog and Shift.
 */

/** The AI feature id: the entitlement catalogue key (`^ai(\.[a-z][a-z0-9_]{0,39}){1,4}$`). */
export const MST_FEATURE_ID = "ai.manager_stock.ask_explain";
/** The skill the answers belong to (pack.meta only, never shown). */
export const MST_SKILL_ID = "manager_stock";

export const MST_TEMPLATES_VERSION = "mst-templates/1";
export const MST_MATCH_VERSION = "mst-match/1";
export const MST_PACK_VERSION = "mst-pack/1";
export const MST_OUTPUT_SCHEMA_ID = "manager_stock.answer/1";
/** Ledger metadata of the repo-owned deterministic answer template. */
export const MST_PROMPT_TEMPLATE_ID = "manager_stock.answer";
export const MST_PROMPT_TEMPLATE_VERSION = "1";
export const MST_TASK_CLASS = "manager_stock_deterministic_answer";
export const MST_AUDIT_ACTION = "ai.manager_stock.explain";

/**
 * The closed catalogue `mst-templates/1`: ST-01 one product at one store, ST-02 what to reorder, ST-03
 * below the reorder level, ST-04 the figures that cannot be trusted, ST-05 how fresh the figures are.
 */
export const MST_TEMPLATE_IDS = ["ST-01", "ST-02", "ST-03", "ST-04", "ST-05"] as const;
export type MstTemplateId = (typeof MST_TEMPLATE_IDS)[number];

/** The roles of the route: those of the three reads. */
export const MST_ROLES = ["owner", "tenant_admin", "store_manager"] as const;

/** `mst-answer-codes/1` that refuse: a successful outcome of the feature, never charged. */
export const MST_REFUSAL_CODES = [
  "misconduct_attribution_not_supported",
  "write_action_not_supported",
  "medication_equivalence_refused",
  "stock_value_not_supported",
  "forecast_not_supported",
  "product_and_store_required",
  "unsupported_question",
] as const;
export type MstRefusalCode = (typeof MST_REFUSAL_CODES)[number];

/** `mst-answer-codes/1` that decline inside an answer: the facts are still shown. */
export const MST_DECLINES = ["causal_not_supported", "partial_data_not_conclusive"] as const;
export type MstDecline = (typeof MST_DECLINES)[number];

export const MST_NOTICES = [
  "received_only",
  "figure_not_trusted",
  "sales_do_not_lower_stock",
  "store_local_days",
  "short_history",
  "other_units_not_counted",
  "pace_may_understate",
  "truncated_list",
  "parameters_from_controls_only",
] as const;
export type MstNotice = (typeof MST_NOTICES)[number];

/** What the reads cannot say, stated instead of filled by a computation. */
export const MST_GAPS = [
  "terminals_may_hold_unsent_sales",
  "supplier_orders_and_lead_times_not_counted",
  "only_products_sold_or_in_stock",
  "only_products_with_a_reorder_level",
  "trust_only_for_listed",
] as const;
export type MstGap = (typeof MST_GAPS)[number];

/** The gateway reasons a tier-0 request can reach as a 200 `unavailable` (same set as Manager Sales). */
export const MST_UNAVAILABLE_CODES = [
  "feature_disabled_system",
  "tenant_inactive",
  "not_entitled",
  "trial_expired",
  "grace_read_only",
  "feature_disabled_tenant",
  "entitlement_unavailable",
  "quota_exhausted",
  "spend_cap_reached",
  "free_credit_exhausted",
  "evidence_unavailable",
] as const;
export type MstUnavailableCode = (typeof MST_UNAVAILABLE_CODES)[number];

/** The allowlisted GET-equivalent reads. Never an order, a transfer, a count or a level write. */
export const MST_OPERATIONS = ["consoleGetReorderExplanation", "consoleListReorderSuggestions", "consoleListLowStock"] as const;
export type MstOperationId = (typeof MST_OPERATIONS)[number];

/** The rows an answer lists. */
export const MST_LIST_ROWS = 20;
