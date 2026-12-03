/**
 * RT-1689 (RT-1644 amendment, AI-WS05C S09) — the pinned versions and closed vocabularies of the
 * Manager Catalog Quality Ask/Explain deterministic Tier-0 feature (contract
 * `ai-manager-catalog-explain.openapi.yaml` 1.0.0-draft). Explain-only: every catalog action stays a
 * human Console flow. Every set here mirrors a contract enum; a spec cross-checks them. A sibling of
 * Manager Sales and Manager Ops, never additive to their routes.
 */

/** The AI feature id: the entitlement catalogue key (`^ai(\.[a-z][a-z0-9_]{0,39}){1,4}$`). */
export const MCX_FEATURE_ID = "ai.manager_catalog.ask_explain";
/** The skill the answers belong to (pack.meta only, never shown). */
export const MCX_SKILL_ID = "manager_catalog";

export const MCX_TEMPLATES_VERSION = "mcx-templates/1";
export const MCX_MATCH_VERSION = "mcx-match/1";
export const MCX_PACK_VERSION = "mcx-pack/1";
export const MCX_OUTPUT_SCHEMA_ID = "manager_catalog.answer/1";
/** Ledger metadata of the repo-owned deterministic answer template. */
export const MCX_PROMPT_TEMPLATE_ID = "manager_catalog.answer";
export const MCX_PROMPT_TEMPLATE_VERSION = "1";
export const MCX_TASK_CLASS = "manager_catalog_deterministic_answer";
export const MCX_AUDIT_ACTION = "ai.manager_catalog.explain";

/** The closed catalogue `mcx-templates/1`. */
export const MCX_TEMPLATE_IDS = ["C-01", "C-02", "C-03", "C-04", "C-05", "C-06", "C-07", "C-08", "C-09"] as const;
export type McxTemplateId = (typeof MCX_TEMPLATE_IDS)[number];

/** The roles of the route (a narrower role per source, `MCX_SOURCE_ROLES`). */
export const MCX_ROLES = ["owner", "tenant_admin", "store_manager"] as const;
export type McxRole = (typeof MCX_ROLES)[number];

/** `mcx-answer-codes/1` that refuse: a successful outcome of the feature, never charged. */
export const MCX_REFUSAL_CODES = [
  "catalog_write_not_supported",
  "match_suggestion_not_supported",
  "medication_equivalence_refused",
  "source_not_permitted",
  "import_not_current",
  "batch_selection_required",
  "finance_source_absent",
  "forecast_not_supported",
  "unsupported_question",
] as const;
export type McxRefusalCode = (typeof MCX_REFUSAL_CODES)[number];

/** The subject slot of `catalog_write_not_supported`: what the caller asked the assistant to do. */
export const MCX_WRITE_SUBJECTS = [
  "link",
  "create_product",
  "dismiss",
  "resolve_row",
  "merge",
  "reassign_identifier",
  "erpnext_item_change",
  "repair_mapping",
  "run_reconciliation",
  "publish_import",
] as const;
export type McxWriteSubject = (typeof MCX_WRITE_SUBJECTS)[number];

/** `mcx-answer-codes/1` that decline inside an answer: the facts are still shown. */
export const MCX_DECLINES = ["partial_data_not_conclusive", "causal_not_supported"] as const;
export type McxDecline = (typeof MCX_DECLINES)[number];

export const MCX_NOTICES = [
  "derived_count",
  "queue_truncated",
  "live_multi_page",
  "tenant_wide_source",
  "run_not_completed",
  "erpnext_view_unavailable",
  "erpnext_view_partial",
  "result_state_live",
  "scan_count_unavailable",
  "parameters_from_controls_only",
] as const;
export type McxNotice = (typeof MCX_NOTICES)[number];

/** The W1 catalog source gaps (§3.4), stated instead of filled by a computation. */
export const MCX_GAPS = ["CG-1", "CG-2", "CG-3", "CG-4", "CG-5", "CG-6", "CG-7", "CG-8"] as const;
export type McxGap = (typeof MCX_GAPS)[number];

/** The gateway reasons a tier-0 request can reach as a 200 `unavailable` (same set as Manager Sales). */
export const MCX_UNAVAILABLE_CODES = [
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
export type McxUnavailableCode = (typeof MCX_UNAVAILABLE_CODES)[number];

/** The allowlisted GET-equivalent reads. Never a link, dismiss, resolve, publish, repair or run trigger. */
export const MCX_OPERATIONS = [
  "consoleGetCatalogImport",
  "consoleListCatalogImportRows",
  "tenantAdminListUnknownItems",
  "listProductReconciliationBacklog",
  "listProductReconciliationRuns",
  "getProductReconciliationRunResults",
] as const;
export type McxOperationId = (typeof MCX_OPERATIONS)[number];

/** How a fact was obtained: as the read returned it, or counted over a completely walked read (N-2). */
export const MCX_DERIVATIONS = ["count_of_records"] as const;

/** The Console screens a cleanup-candidate link opens (§6). Never an API action. */
export const MCX_LINK_SCREENS = ["import_errors", "import_review", "unknown_items", "recon_backlog", "recon_run"] as const;
export type McxLinkScreen = (typeof MCX_LINK_SCREENS)[number];

/** The unknown-items list: one page of at most 200 rows (the cursor is ignored by the read, CG-2). */
export const MCX_UNKNOWN_PAGE_SIZE = 200;
/** The import rows walk: pages of 200, at most 25 pages (5000 data rows per batch). */
export const MCX_IMPORT_ROWS_PAGE_SIZE = 200;
export const MCX_IMPORT_ROWS_WALK_CAP = 25;
/** The reconciliation walks (backlog, runs, results): pages of 500, at most 10 pages. */
export const MCX_RECON_PAGE_SIZE = 500;
export const MCX_RECON_WALK_CAP = 10;
/** The item rows an answer lists (the oldest pending identifiers, the rows of an import). */
export const MCX_LIST_ROWS = 20;
/** The longest period of C-05, in days. */
export const MCX_PERIOD_MAX_DAYS = 31;
