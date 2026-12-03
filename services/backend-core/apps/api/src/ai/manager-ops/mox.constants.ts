/**
 * RT-1667 (RT-1642 slices b + c) — the pinned versions and closed vocabularies of the Manager Ops
 * Ask/Explain deterministic Tier-0 feature, the "sync doctor" (contract
 * `ai-manager-ops-explain.openapi.yaml` 1.0.0-draft). Every set here mirrors a contract enum; a spec
 * cross-checks them. A sibling of Manager Sales (`../manager-sales`), never additive to its route.
 */

/** The AI feature id: the entitlement catalogue key (`^ai(\.[a-z][a-z0-9_]{0,39}){1,4}$`). */
export const MOX_FEATURE_ID = "ai.manager_ops.ask_explain";
/** The skill the answers belong to (pack.meta only, never shown). */
export const MOX_SKILL_ID = "manager_ops.sync_doctor";

export const MOX_TEMPLATES_VERSION = "mox-templates/1";
export const MOX_MATCH_VERSION = "mox-match/1";
export const MOX_PACK_VERSION = "mox-pack/1";
export const MOX_OUTPUT_SCHEMA_ID = "manager_ops.answer/1";
/** Ledger metadata of the repo-owned deterministic answer template (`manager_ops.answer/1`). */
export const MOX_PROMPT_TEMPLATE_ID = "manager_ops.answer";
export const MOX_PROMPT_TEMPLATE_VERSION = "1";
export const MOX_TASK_CLASS = "manager_ops_deterministic_answer";
export const MOX_AUDIT_ACTION = "ai.manager_ops.explain";

/** The closed catalogue `mox-templates/1`. */
export const MOX_TEMPLATE_IDS = ["OPS-01", "OPS-02", "OPS-03", "OPS-04", "OPS-05", "OPS-06"] as const;
export type MoxTemplateId = (typeof MOX_TEMPLATE_IDS)[number];

/** The templates that are about one sale: without a `saleRef` they ask the caller to choose one. */
export const MOX_SALE_TEMPLATES: readonly MoxTemplateId[] = ["OPS-03", "OPS-04"];

/** `mox-answer-codes/1` that refuse: a successful outcome of the feature, never charged. */
export const MOX_REFUSAL_CODES = [
  "sale_not_found",
  "sale_selection_required",
  "write_action_not_supported",
  "personal_data_not_supported",
  "forecast_not_supported",
  "unsupported_question",
] as const;
export type MoxRefusalCode = (typeof MOX_REFUSAL_CODES)[number];

/** `mox-answer-codes/1` that decline inside an answer: the facts are still shown. */
export const MOX_DECLINES = ["posting_not_proven", "causal_not_supported", "partial_data_not_conclusive"] as const;
export type MoxDecline = (typeof MOX_DECLINES)[number];

export const MOX_NOTICES = [
  "current_state_only",
  "read_time_not_source_asof",
  "page_truncated",
  "tenant_level_fact",
  "processing_pending",
  "posting_pending",
  "state_unknown",
  "domain_not_available",
  "parameters_from_controls_only",
] as const;
export type MoxNotice = (typeof MOX_NOTICES)[number];

/** What the reads cannot say, stated instead of filled by a computation. */
export const MOX_GAPS = [
  "tenant_level_fact",
  "timeline_no_erp_events",
  "quarantine_open_only",
  "backlog_no_match",
  "backlog_walk_capped",
] as const;
export type MoxGap = (typeof MOX_GAPS)[number];

/** The gateway reasons a tier-0 request can reach as a 200 `unavailable` (same set as Manager Sales). */
export const MOX_UNAVAILABLE_CODES = [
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
export type MoxUnavailableCode = (typeof MOX_UNAVAILABLE_CODES)[number];

/** The allowlisted GET-equivalent reads. Never a repair, a write-off or any POST. */
export const MOX_OPERATIONS = [
  "consoleGetSyncOpsSummary",
  "consoleGetSaleSyncStatus",
  "consoleGetSaleAuditTimeline",
  "consoleListQuarantinedSales",
  "consoleGetSale",
  "consoleListPostingBacklog",
] as const;
export type MoxOperationId = (typeof MOX_OPERATIONS)[number];

export const MOX_COMPLETENESS = ["snapshot_at_asof", "read_time_only", "page_only"] as const;
export type MoxCompleteness = (typeof MOX_COMPLETENESS)[number];

/** The first failing boundary (the E1 vocabulary, `test/ai/eval/e1/e1.types.ts`). */
export const MOX_BOUNDARIES = [
  "none_failed",
  "bc_sale_processing",
  "erp_sale_posting",
  "erp_reversal_posting",
  "undetermined",
  "not_applicable",
] as const;
export type MoxBoundary = (typeof MOX_BOUNDARIES)[number];

export const MOX_SYNC_STATES = ["captured", "synced", "failed-retryable", "failed-needs-repair", "unknown", "not_read"] as const;
export type MoxSyncState = (typeof MOX_SYNC_STATES)[number];

export const MOX_ERP_POSTING_STATES = ["posted", "pending", "failed", "unknown", "not_read"] as const;
export type MoxErpPostingState = (typeof MOX_ERP_POSTING_STATES)[number];

/** The E1 rule ids that decide a diagnosis (`e1.baseline.tracks.ts`), plus U1: an enum value this build does not know. */
export const MOX_DIAGNOSIS_RULES = ["A2", "A3", "A4", "B1", "B2", "B3", "B4", "B5", "B7", "C3", "C4", "U1"] as const;
export type MoxDiagnosisRule = (typeof MOX_DIAGNOSIS_RULES)[number];

/** The backlog walk bound (E1 OD-3): at most 10 pages of 200 rows. */
export const MOX_BACKLOG_PAGE_SIZE = 200;
export const MOX_BACKLOG_WALK_CAP = 10;
/** The quarantine list: the first page only, at most 200 rows, state `open` (v1). */
export const MOX_QUARANTINE_PAGE_SIZE = 200;

/**
 * The audit-timeline entries an answer carries (the read is not paged): the first N, in read order.
 * More than N is stated with the `page_truncated` notice; the answer never counts the rest.
 */
export const MOX_TIMELINE_MAX_ENTRIES = 256;
