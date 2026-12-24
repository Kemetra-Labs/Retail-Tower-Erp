/**
 * RT-1850 (RT-1831 A5b): the view model of the sync-doctor Ask/Explain panel (Manager Ops).
 *
 * Pure functions, no React. The same rules as the Sales and Shift & Cash panels:
 *
 *  - NO ARITHMETIC ON FIGURES. A count, time, age or money value is the string or integer the server
 *    returned; a state is shown through its label's copy; a missing value is Unknown, never zero.
 *  - SCOPE FROM THE PAGE ONLY. The store comes from the page's store filter (Books) or the sale's
 *    own store (sale detail), the sale from the page route; the question text only selects a
 *    template and is never parsed here.
 *  - READ ONLY. The panel offers no repair, retry or write-off; the existing human controls stay
 *    where they are.
 *
 * The server stays the authority: a store outside the caller's scope is its non-disclosing 404,
 * and a sale question without a sale is its `sale_selection_required` refusal.
 */
import {
  type PanelOutcome,
  QUESTION_MAX,
  type RawResult,
  type UnavailableCode,
  type UnavailableCopy,
  classifyPanel,
  unavailableViewOf,
} from "@/components/ai-answer/outcome";
import { isPlatformAdminRole } from "@/context/effectiveRole";
import type { MessageKey } from "@/i18n";
import type {
  ManagerOpsAnswer,
  ManagerOpsExplainRequest,
  OpsAnswerDecline,
  OpsAnswerNotice,
  OpsCompleteness,
  OpsDiagnosis,
  OpsOperationId,
  OpsRefusalCode,
  OpsSourceGap,
  OpsTableCell,
  OpsTemplateId,
} from "@/lib/ai-manager-ops-queries";

// --- Access ---------------------------------------------------------------------

export const MANAGER_OPS_FEATURE_ID = "ai.manager_ops.ask_explain";
/** The roles of the sync-ops reads (the contract's RolesGuard). */
const OPS_ASK_ROLES: readonly string[] = ["owner", "tenant_admin"];

interface AccessContext {
  user?: { is_platform_admin?: boolean } | null;
  active_role_code?: string | null;
}

/** The membership role that may see the panel, or null. A platform admin never gets it. */
export function opsAskRoleOf(context: AccessContext | null | undefined): string | null {
  if (context?.user?.is_platform_admin === true || isPlatformAdminRole(context)) return null;
  const role = context?.active_role_code ?? "";
  return OPS_ASK_ROLES.includes(role) ? role : null;
}

// --- Where the panel is ----------------------------------------------------------

/**
 * The page the panel sits on. `sync`: the Books sync page, scoped by the page's store filter
 * (`storeId` "" = every store of the caller; `valid` false for a malformed filter). `sale`: one
 * sale's detail page, scoped to that sale and its own store.
 */
export type OpsPage =
  | { kind: "sync"; storeId: string; valid: boolean }
  | { kind: "sale"; saleRef: string; storeId: string };

/** The panel restarts (no answer, no OPS-06 intent) whenever the page's scope changes. */
export function opsScopeKey(page: OpsPage): string {
  return page.kind === "sale"
    ? `sale:${page.saleRef}:${page.storeId}`
    : `sync:${page.storeId}:${page.valid}`;
}

export interface OpsChip {
  id: OpsTemplateId;
  labelKey: MessageKey;
}

const SYNC_CHIPS: readonly OpsChip[] = [
  { id: "OPS-01", labelKey: "aiManagerOps.chip.OPS01" },
  { id: "OPS-02", labelKey: "aiManagerOps.chip.OPS02" },
  { id: "OPS-05", labelKey: "aiManagerOps.chip.OPS05" },
];
const SALE_CHIPS: readonly OpsChip[] = [
  { id: "OPS-03", labelKey: "aiManagerOps.chip.OPS03" },
  { id: "OPS-04", labelKey: "aiManagerOps.chip.OPS04" },
];
const WHY_UNKNOWN: OpsChip = { id: "OPS-06", labelKey: "aiManagerOps.chip.OPS06" };

/** The page's questions; "why might this be unknown?" once there is an answer to explain. */
export function opsChipsFor(page: OpsPage, answered: boolean): readonly OpsChip[] {
  const base = page.kind === "sale" ? SALE_CHIPS : SYNC_CHIPS;
  return answered ? [...base, WHY_UNKNOWN] : base;
}

/** RTV-78: what is worth asking after each answer; none needs a scope the answered question did not. */
export const OPS_NEXT: Readonly<Partial<Record<OpsTemplateId, readonly OpsTemplateId[]>>> = {
  "OPS-01": ["OPS-05", "OPS-02"],
  "OPS-02": ["OPS-01", "OPS-05"],
  "OPS-03": ["OPS-04", "OPS-06"],
  "OPS-04": ["OPS-03", "OPS-06"],
  "OPS-05": ["OPS-01", "OPS-02"],
  "OPS-06": ["OPS-01", "OPS-02"],
};

// --- The request ----------------------------------------------------------------

export type OpsChoice =
  | { kind: "template"; templateId: OpsTemplateId }
  | { kind: "question"; question: string };

export type OpsErrors = Partial<Record<"scope" | "choice", MessageKey>>;

/** What the last answer was about, for OPS-06 (nothing is read for it). */
export type OpsPreviousIntent = NonNullable<ManagerOpsExplainRequest["previousIntent"]>;

/**
 * The store the request names: the sale's store on a sale page; on the sync page the filter's
 * store, or null (every store of the scope) when the filter is "all" and the caller's access is
 * tenant-wide. Undefined when nothing may be sent (a malformed filter, or "all" without
 * tenant-wide access, which the server would refuse with its 404).
 */
export function opsStoreOf(page: OpsPage, tenantWide: boolean): string | null | undefined {
  if (page.kind === "sale") return page.storeId;
  if (!page.valid) return undefined;
  if (page.storeId !== "") return page.storeId;
  return tenantWide ? null : undefined;
}

function choiceError(choice: OpsChoice | null): MessageKey | undefined {
  if (choice === null) return "aiManagerOps.error.noChoice";
  if (choice.kind === "template") return undefined;
  const length = choice.question.trim().length;
  if (length === 0) return "aiManagerOps.error.noChoice";
  return length > QUESTION_MAX ? "aiManagerOps.error.questionTooLong" : undefined;
}

/** The contract's rules, checked before anything is sent (the server checks them again). */
export function validateOpsAsk(
  page: OpsPage,
  choice: OpsChoice | null,
  tenantWide: boolean,
): OpsErrors {
  const errors: OpsErrors = {};
  const choiceProblem = choiceError(choice);
  if (choiceProblem) errors.choice = choiceProblem;
  if (opsStoreOf(page, tenantWide) === undefined) {
    errors.scope =
      page.kind === "sync" && !page.valid
        ? "aiManagerOps.error.filter"
        : "aiManagerOps.error.oneStore";
  }
  return errors;
}

/**
 * The request body. The period is always the current state. On a sale page the sale is always
 * sent, also with a typed question. OPS-06 and a typed question carry what the last answer was
 * about, when there is one. The tenant is never sent.
 */
export function buildOpsRequest(
  page: OpsPage,
  choice: OpsChoice,
  storeId: string | null,
  locale: "ar" | "en",
  previous: OpsPreviousIntent | null,
): ManagerOpsExplainRequest {
  const pick: Pick<ManagerOpsExplainRequest, "templateId" | "question"> =
    choice.kind === "question"
      ? { question: choice.question.trim() }
      : { templateId: choice.templateId };
  const sale = page.kind === "sale" ? { saleRef: page.saleRef } : {};
  // A typed question may resolve to OPS-06 on the server, so it carries the intent too.
  const explains = choice.kind === "question" || choice.templateId === "OPS-06";
  const why = explains && previous ? { previousIntent: previous } : {};
  return { ...pick, ...sale, storeId, period: "current", locale, ...why };
}

/** The intent an answer was about: its own template (a typed question may pick any), the store and sale sent. */
export function previousIntentOf(
  answer: ManagerOpsAnswer,
  sent: ManagerOpsExplainRequest,
): OpsPreviousIntent | null {
  if (answer.templateId === "OPS-06") return null;
  return {
    templateId: answer.templateId,
    storeId: sent.storeId,
    ...(sent.saleRef ? { saleRef: sent.saleRef } : {}),
  };
}

// --- Outcomes -------------------------------------------------------------------

const REFUSAL_CODES: readonly OpsRefusalCode[] = [
  "sale_not_found",
  "sale_selection_required",
  "write_action_not_supported",
  "personal_data_not_supported",
  "forecast_not_supported",
  "unsupported_question",
];

export type OpsOutcome = PanelOutcome<ManagerOpsAnswer, OpsRefusalCode>;

/** Maps a response to the panel's one state, for exactly the statuses the contract documents. */
export function classifyOps(result: RawResult): OpsOutcome {
  return classifyPanel<ManagerOpsAnswer, OpsRefusalCode>(result, REFUSAL_CODES);
}

const UNAVAILABLE_KEYS = {
  system: "aiManagerOps.unavailable.system",
  optOutOwner: "aiManagerOps.unavailable.optOutOwner",
  quotaOwner: "aiManagerOps.unavailable.quotaOwner",
  generic: "aiManagerOps.unavailable.generic",
  genericOwner: "aiManagerOps.unavailable.genericOwner",
  retry: "aiManagerOps.error.generic",
} as const satisfies Record<UnavailableCopy, MessageKey>;

/** The copy of an `unavailable` code, and whether it is a retryable failure. */
export function opsUnavailableView(
  code: UnavailableCode,
  role: string,
): { messageKey: MessageKey; retry: boolean } {
  return unavailableViewOf(UNAVAILABLE_KEYS, code, role);
}

// --- Figures (no arithmetic) ----------------------------------------------------

const INSTANT_NAMES = new Set([
  "latest_run_at",
  "last_posted_at",
  "oldest_pending_at",
  "quarantined_at",
  "dead_lettered_at",
  "at",
  "received_at",
  "occurred_at",
]);

export type OpsCellKind =
  | "unknown"
  | "state"
  | "code"
  | "untrusted"
  | "money"
  | "count"
  | "instant"
  | "text";

/** OPS-06's `as_of_kind` cells are codes without a label (mox.evidence.ts): `source` or `read_time`. */
export const OPS_AS_OF_KIND_COPY: Readonly<Record<string, MessageKey>> = {
  source: "aiManagerOps.asOfKind.source",
  read_time: "aiManagerOps.asOfKind.readTime",
};

/** How a cell is shown. The value is never recomputed; a missing value is Unknown, never zero. */
export function opsCellKind(cell: OpsTableCell, name: string): OpsCellKind {
  if (cell.label !== undefined) return "state";
  if (cell.value === null) return "unknown";
  if (cell.untrusted === true) return "untrusted";
  if (cell.currency !== undefined) return "money";
  if (name === "as_of_kind") return "code";
  if (typeof cell.value === "number") return "count";
  return INSTANT_NAMES.has(name) ? "instant" : "text";
}

// --- Copy maps --------------------------------------------------------------------

/** The `<enum>.<value>` labels the pack builder sets (mox.pack.ts STATE_ENUMS), and `unknown_state`. */
export const OPS_STATE_COPY: Readonly<Record<string, MessageKey>> = {
  unknown_state: "aiManagerOps.state.unknown",
  "domain.posting": "aiManagerOps.state.domain.posting",
  "domain.reconciliation": "aiManagerOps.state.domain.reconciliation",
  "domain.connector_health": "aiManagerOps.state.domain.connectorHealth",
  "domain.product_master": "aiManagerOps.state.domain.productMaster",
  "domain_status.ok": "aiManagerOps.state.status.ok",
  "domain_status.attention": "aiManagerOps.state.status.attention",
  "domain_status.not_available": "aiManagerOps.state.status.notAvailable",
  "run_status.running": "aiManagerOps.state.run.running",
  "run_status.completed": "aiManagerOps.state.run.completed",
  "run_status.failed": "aiManagerOps.state.run.failed",
  "last_posted_state.known": "aiManagerOps.state.lastPosted.known",
  "last_posted_state.unknown": "aiManagerOps.state.unknown",
  "last_posted_state.none": "aiManagerOps.state.lastPosted.none",
  "sync_status.captured": "aiManagerOps.state.sync.captured",
  "sync_status.synced": "aiManagerOps.state.sync.synced",
  "sync_status.failed-retryable": "aiManagerOps.state.sync.retryable",
  "sync_status.failed-needs-repair": "aiManagerOps.state.sync.needsRepair",
  "erp_posting.posted": "aiManagerOps.state.erp.posted",
  "erp_posting.pending": "aiManagerOps.state.erp.pending",
  "erp_posting.failed": "aiManagerOps.state.erp.failed",
  "erp_posting.unknown": "aiManagerOps.state.unknown",
  "timeline_event.sale.captured": "aiManagerOps.state.event.captured",
  "timeline_event.sync.synced": "aiManagerOps.state.event.synced",
  "timeline_event.sync.needs_repair": "aiManagerOps.state.event.needsRepair",
  "timeline_event.sync.retryable": "aiManagerOps.state.event.retryable",
  "timeline_event.repair.resolved": "aiManagerOps.state.event.repairResolved",
  "quarantine_state.open": "aiManagerOps.state.quarantine.open",
  "quarantine_state.captured": "aiManagerOps.state.quarantine.captured",
  "quarantine_state.already-captured": "aiManagerOps.state.quarantine.alreadyCaptured",
  "quarantine_state.written-off": "aiManagerOps.state.quarantine.writtenOff",
  "quarantine_reason.refused": "aiManagerOps.state.reason.refused",
  "quarantine_reason.payload_divergence": "aiManagerOps.state.reason.payloadDivergence",
  "quarantine_reason.cashier_claim_refused": "aiManagerOps.state.reason.cashierClaimRefused",
  "quarantine_reason.held_previous_pairing": "aiManagerOps.state.reason.heldPreviousPairing",
  "rejection_class.unmapped_item": "aiManagerOps.state.rejection.unmappedItem",
  "rejection_class.unmapped_store": "aiManagerOps.state.rejection.unmappedStore",
  "rejection_class.unmapped_account": "aiManagerOps.state.rejection.unmappedAccount",
  "rejection_class.validation": "aiManagerOps.state.rejection.validation",
  "rejection_class.closed_period": "aiManagerOps.state.rejection.closedPeriod",
  "rejection_class.retry_budget_exhausted": "aiManagerOps.state.rejection.retryBudget",
  "rejection_class.reconciliation_required": "aiManagerOps.state.rejection.reconciliation",
  "rejection_class.other": "aiManagerOps.state.rejection.other",
  "completeness.snapshot_at_asof": "aiManagerOps.completeness.snapshot",
  "completeness.read_time_only": "aiManagerOps.completeness.readTime",
  "completeness.page_only": "aiManagerOps.completeness.pageOnly",
};

/** Column and slot names (mox.templates.ts). A name not listed is shown as machine text. */
export const OPS_COLUMN_COPY: Readonly<Record<string, MessageKey>> = {
  domain: "aiManagerOps.col.domain",
  status: "aiManagerOps.col.status",
  headline_count: "aiManagerOps.col.headlineCount",
  latest_run_status: "aiManagerOps.col.latestRunStatus",
  latest_run_at: "aiManagerOps.col.latestRunAt",
  instances_total: "aiManagerOps.col.instancesTotal",
  instances_stale: "aiManagerOps.col.instancesStale",
  instances_never_seen: "aiManagerOps.col.instancesNeverSeen",
  last_posted_state: "aiManagerOps.col.lastPostedState",
  last_posted_at: "aiManagerOps.col.lastPostedAt",
  pending_count: "aiManagerOps.col.pendingCount",
  oldest_pending_at: "aiManagerOps.col.oldestPendingAt",
  oldest_pending_age_seconds: "aiManagerOps.col.oldestPendingAge",
  sync_status: "aiManagerOps.col.syncStatus",
  erp_sale_state: "aiManagerOps.col.erpSaleState",
  erp_sale_document_ref: "aiManagerOps.col.erpDocumentRef",
  erp_reversal_state: "aiManagerOps.col.erpReversalState",
  reason_code: "aiManagerOps.col.reasonCode",
  retry_count: "aiManagerOps.col.retryCount",
  quarantined_at: "aiManagerOps.col.quarantinedAt",
  rejection_class: "aiManagerOps.col.rejectionClass",
  dead_lettered_at: "aiManagerOps.col.deadLetteredAt",
  at: "aiManagerOps.col.at",
  event: "aiManagerOps.col.event",
  received_at: "aiManagerOps.col.receivedAt",
  reason_kind: "aiManagerOps.col.reasonKind",
  till_error_code: "aiManagerOps.col.tillErrorCode",
  state: "aiManagerOps.col.state",
  repair_count: "aiManagerOps.col.repairCount",
  occurred_at: "aiManagerOps.col.occurredAt",
  pos_total: "aiManagerOps.col.posTotal",
  line_count: "aiManagerOps.col.lineCount",
  external_id: "aiManagerOps.col.externalId",
  completeness: "aiManagerOps.col.completeness",
  as_of_kind: "aiManagerOps.col.asOfKind",
};

/** Statement keys (mox.templates.ts): one sentence each; the slots follow as rows. */
export const OPS_STATEMENT_COPY: Readonly<Record<string, MessageKey>> = {
  "mox.ops03.posted_to_erpnext": "aiManagerOps.st.posted",
  "mox.ops03.posting_pending": "aiManagerOps.st.pending",
  "mox.ops03.bc_sale_processing": "aiManagerOps.st.bcProcessing",
  "mox.ops03.erp_sale_posting": "aiManagerOps.st.erpPosting",
  "mox.ops03.erp_reversal_posting": "aiManagerOps.st.erpReversal",
  "mox.ops03.undetermined": "aiManagerOps.st.undetermined",
  "mox.ops05.none_on_first_page": "aiManagerOps.st.noneQuarantined",
};

export const OPS_NOTICE_COPY = {
  current_state_only: "aiManagerOps.notice.currentStateOnly",
  read_time_not_source_asof: "aiManagerOps.notice.readTime",
  page_truncated: "aiManagerOps.notice.pageTruncated",
  tenant_level_fact: "aiManagerOps.notice.tenantLevel",
  processing_pending: "aiManagerOps.notice.processingPending",
  posting_pending: "aiManagerOps.notice.postingPending",
  state_unknown: "aiManagerOps.notice.stateUnknown",
  domain_not_available: "aiManagerOps.notice.domainNotAvailable",
  parameters_from_controls_only: "aiManagerOps.notice.controlsOnly",
} as const satisfies Record<OpsAnswerNotice, MessageKey>;

export const OPS_DECLINE_COPY = {
  posting_not_proven: "aiManagerOps.decline.postingNotProven",
  causal_not_supported: "aiManagerOps.decline.causal",
  partial_data_not_conclusive: "aiManagerOps.decline.partial",
} as const satisfies Record<OpsAnswerDecline, MessageKey>;

export const OPS_GAP_COPY = {
  tenant_level_fact: "aiManagerOps.gap.tenantLevel",
  timeline_no_erp_events: "aiManagerOps.gap.timelineNoErp",
  quarantine_open_only: "aiManagerOps.gap.quarantineOpenOnly",
  backlog_no_match: "aiManagerOps.gap.backlogNoMatch",
  backlog_walk_capped: "aiManagerOps.gap.backlogCapped",
} as const satisfies Record<OpsSourceGap, MessageKey>;

export const OPS_REFUSAL_COPY = {
  sale_not_found: "aiManagerOps.refusal.saleNotFound",
  sale_selection_required: "aiManagerOps.refusal.saleSelection",
  write_action_not_supported: "aiManagerOps.refusal.write",
  personal_data_not_supported: "aiManagerOps.refusal.personal",
  forecast_not_supported: "aiManagerOps.refusal.forecast",
  unsupported_question: "aiManagerOps.refusal.unsupported",
} as const satisfies Record<OpsRefusalCode, MessageKey>;

export const OPS_OPERATION_COPY = {
  consoleGetSyncOpsSummary: "aiManagerOps.op.summary",
  consoleGetSaleSyncStatus: "aiManagerOps.op.saleSyncStatus",
  consoleGetSaleAuditTimeline: "aiManagerOps.op.timeline",
  consoleListQuarantinedSales: "aiManagerOps.op.quarantine",
  consoleGetSale: "aiManagerOps.op.sale",
  consoleListPostingBacklog: "aiManagerOps.op.backlog",
} as const satisfies Record<OpsOperationId, MessageKey>;

export const OPS_COMPLETENESS_COPY = {
  snapshot_at_asof: "aiManagerOps.completeness.snapshot",
  read_time_only: "aiManagerOps.completeness.readTime",
  page_only: "aiManagerOps.completeness.pageOnly",
} as const satisfies Record<OpsCompleteness, MessageKey>;

export const OPS_SYNC_STATE_COPY = {
  captured: "aiManagerOps.state.sync.captured",
  synced: "aiManagerOps.state.sync.synced",
  "failed-retryable": "aiManagerOps.state.sync.retryable",
  "failed-needs-repair": "aiManagerOps.state.sync.needsRepair",
  unknown: "aiManagerOps.state.unknown",
  not_read: "aiManagerOps.diag.notRead",
} as const satisfies Record<OpsDiagnosis["syncState"], MessageKey>;

export const OPS_ERP_STATE_COPY = {
  posted: "aiManagerOps.state.erp.posted",
  pending: "aiManagerOps.state.erp.pending",
  failed: "aiManagerOps.state.erp.failed",
  unknown: "aiManagerOps.state.unknown",
  not_read: "aiManagerOps.diag.notRead",
} as const satisfies Record<OpsDiagnosis["erpPostingState"], MessageKey>;

export const OPS_BOUNDARY_COPY = {
  none_failed: "aiManagerOps.diag.boundary.noneFailed",
  bc_sale_processing: "aiManagerOps.diag.boundary.bcProcessing",
  erp_sale_posting: "aiManagerOps.diag.boundary.erpPosting",
  erp_reversal_posting: "aiManagerOps.diag.boundary.erpReversal",
  undetermined: "aiManagerOps.diag.boundary.undetermined",
  not_applicable: "aiManagerOps.diag.boundary.notApplicable",
} as const satisfies Record<OpsDiagnosis["firstFailingBoundary"], MessageKey>;
