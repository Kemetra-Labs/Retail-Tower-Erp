/**
 * RT-1696 (RT-1643 amendment, AI-WS05C S04) — the pinned versions and closed vocabularies of the
 * Manager Shift & Cash Ask/Explain deterministic Tier-0 feature (contract
 * `ai-manager-shift-explain.openapi.yaml` 1.0.0-draft). Explain-only: every shift and cash action
 * stays a human Console or POS flow. Every set here mirrors a contract enum; a spec cross-checks
 * them. A sibling of Manager Sales, Ops and Catalog, never additive to their routes.
 */

/** The AI feature id: the entitlement catalogue key (`^ai(\.[a-z][a-z0-9_]{0,39}){1,4}$`). */
export const MSH_FEATURE_ID = "ai.manager_shift.ask_explain";
/** The skill the answers belong to (pack.meta only, never shown). */
export const MSH_SKILL_ID = "manager_shift";

export const MSH_TEMPLATES_VERSION = "msh-templates/1";
export const MSH_MATCH_VERSION = "msh-match/1";
export const MSH_PACK_VERSION = "msh-pack/1";
export const MSH_OUTPUT_SCHEMA_ID = "manager_shift.answer/1";
/** Ledger metadata of the repo-owned deterministic answer template. */
export const MSH_PROMPT_TEMPLATE_ID = "manager_shift.answer";
export const MSH_PROMPT_TEMPLATE_VERSION = "1";
export const MSH_TASK_CLASS = "manager_shift_deterministic_answer";
export const MSH_AUDIT_ACTION = "ai.manager_shift.explain";

/**
 * The closed catalogue `msh-templates/1`. `T-S7` (the current variance limit) is in the catalogue
 * but disabled until W6 adds `asOf` and `effectiveFrom` to the policy reads (D-W6-2): selecting it
 * is `unsupported_question`.
 */
export const MSH_TEMPLATE_IDS = ["T-S1", "T-S2", "T-S3", "T-S4", "T-S5", "T-S6", "T-S7", "T-S8"] as const;
export type MshTemplateId = (typeof MSH_TEMPLATE_IDS)[number];

/** The roles of the route. Open shifts need owner / tenant_admin with all-store access as well. */
export const MSH_ROLES = ["owner", "tenant_admin", "store_manager"] as const;
export type MshRole = (typeof MSH_ROLES)[number];

/** `msh-answer-codes/1` that refuse: a successful outcome of the feature, never charged. */
export const MSH_REFUSAL_CODES = [
  "misconduct_attribution_not_supported",
  "write_action_not_supported",
  "open_shifts_not_available_for_role",
  "forecast_not_supported",
  "unsupported_question",
] as const;
export type MshRefusalCode = (typeof MSH_REFUSAL_CODES)[number];

/** `msh-answer-codes/1` that decline inside an answer: the facts are still shown. */
export const MSH_DECLINES = ["causal_not_supported", "partial_data_not_conclusive", "person_not_named"] as const;
export type MshDecline = (typeof MSH_DECLINES)[number];

export const MSH_NOTICES = [
  "received_only",
  "close_may_be_pending",
  "pos_clock",
  "local_date_window",
  "policy_unknown",
  "policy_flagged",
  "approver_check_pending",
  "forced_close",
  "open_shift_server_view",
  "truncated_list",
  "multi_currency",
  "legacy_shift",
  "parameters_from_controls_only",
  "includes_closes_received_by",
] as const;
export type MshNotice = (typeof MSH_NOTICES)[number];

/** The W6 source gaps (amendment §5), stated instead of filled by a computation. */
export const MSH_GAPS = ["SG-1", "SG-2", "SG-3", "SG-4", "SG-5", "SG-6", "SG-7"] as const;
export type MshGap = (typeof MSH_GAPS)[number];

/** The gateway reasons a tier-0 request can reach as a 200 `unavailable` (same set as Manager Sales). */
export const MSH_UNAVAILABLE_CODES = [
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
export type MshUnavailableCode = (typeof MSH_UNAVAILABLE_CODES)[number];

/** The allowlisted GET-equivalent reads. Never a force close, a reopen, an adjustment or a policy write. */
export const MSH_OPERATIONS = ["consoleListShiftCloses", "consoleGetShiftClose", "consoleGetOpenShiftsSummary", "consoleListOpenShifts"] as const;
export type MshOperationId = (typeof MSH_OPERATIONS)[number];

/** How complete a source is: closes are only those received by the server; open shifts are the server's view. */
export const MSH_COMPLETENESS = ["received_only", "server_view"] as const;
export type MshCompleteness = (typeof MSH_COMPLETENESS)[number];

/** The stores a closes-list answer may name (one read per store, each in its own local day). */
export const MSH_STORES_MAX = 20;
/** One page of the closes list per store (the read's maximum page size). */
export const MSH_CLOSES_PAGE_SIZE = 200;
/** The closes rows an answer lists. */
export const MSH_LIST_ROWS = 20;
/** The open shifts T-S6 lists. */
export const MSH_OPEN_ROWS = 20;
/** The per-store rows T-S5 lists. */
export const MSH_SUMMARY_STORES = 20;
