import {
  type PanelOutcome,
  QUESTION_MAX,
  type RawResult,
  type UnavailableCode,
  type UnavailableCopy,
  classifyPanel,
  isObject,
  unavailableViewOf,
} from "@/components/ai-answer/outcome";
import { isPlatformAdminRole } from "@/context/effectiveRole";
import type { MessageKey } from "@/i18n";
import type {
  CatalogAnswerDecline,
  CatalogAnswerNotice,
  CatalogOperationId,
  CatalogRefusalCode,
  CatalogSourceGap,
  CatalogTableCell,
  CatalogTemplateId,
  ManagerCatalogAnswer,
  ManagerCatalogExplainRequest,
} from "@/lib/ai-manager-catalog-queries";
/**
 * RTV-56: the view model of the catalog quality Ask/Explain panel (Manager Catalog). Pure, no React.
 *
 *  - NO ARITHMETIC ON FIGURES. A count or instant is what the server returned; a state is shown
 *    through its label's copy; a missing value is Unknown, never zero.
 *  - SCOPE FROM THE PAGE ONLY. Stores come from the page's scope (the active store, else every store
 *    of the caller's grant), the batch from the import page's route, the period from the panel's
 *    date fields. The question text only selects a template and is never parsed here.
 *  - READ ONLY. The panel offers no link, dismiss, resolve, publish or reconciliation run; answers
 *    carry Console links to the screens where a person does that.
 */
import { CATALOG_IMPORT_ISSUE_CODES } from "@/lib/catalog-import-issue-codes";

// --- Access ---------------------------------------------------------------------

export const MANAGER_CATALOG_FEATURE_ID = "ai.manager_catalog.ask_explain";

export type CatalogAskRole = "owner" | "tenant_admin" | "store_manager";
const ASK_ROLES: readonly string[] = ["owner", "tenant_admin", "store_manager"];

interface AccessContext {
  user?: { is_platform_admin?: boolean } | null;
  active_role_code?: string | null;
}

/** The membership role that may see the panel, or null. A platform admin never gets it. */
export function catalogAskRoleOf(context: AccessContext | null | undefined): CatalogAskRole | null {
  if (context?.user?.is_platform_admin === true || isPlatformAdminRole(context)) return null;
  const role = context?.active_role_code ?? "";
  return ASK_ROLES.includes(role) ? (role as CatalogAskRole) : null;
}

// --- Where the panel is ----------------------------------------------------------

/** `products`: the Products workspace. `import`: one import batch's screens. */
export type CatalogPage = { kind: "products" } | { kind: "import"; batchId: string };

export interface CatalogChip {
  id: CatalogTemplateId;
  labelKey: MessageKey;
}

const chip = (id: CatalogTemplateId, labelKey: MessageKey): CatalogChip => ({ id, labelKey });
const C01 = chip("C-01", "aiManagerCatalog.chip.C01");
const C02 = chip("C-02", "aiManagerCatalog.chip.C02");
const C03 = chip("C-03", "aiManagerCatalog.chip.C03");
const C04 = chip("C-04", "aiManagerCatalog.chip.C04");
const C05 = chip("C-05", "aiManagerCatalog.chip.C05");
const C06 = chip("C-06", "aiManagerCatalog.chip.C06");
const C07 = chip("C-07", "aiManagerCatalog.chip.C07");
const C08 = chip("C-08", "aiManagerCatalog.chip.C08");
const C09 = chip("C-09", "aiManagerCatalog.chip.C09");

/**
 * The page's questions. Imports and reconciliation are owner and tenant-admin reads, so a store
 * manager is never offered them (the server refuses them as `source_not_permitted`).
 */
export function catalogChipsFor(page: CatalogPage, role: CatalogAskRole): readonly CatalogChip[] {
  const wide = role !== "store_manager";
  if (page.kind === "import") return wide ? [C01, C02, C08, C09] : [];
  return wide ? [C03, C04, C05, C06, C07, C08, C09] : [C03, C04, C05, C08, C09];
}

/**
 * RTV-78: what is worth asking after each answer. "Which are new?" (C-05) is never one of them: it
 * needs days the answered question did not.
 */
export const CATALOG_NEXT: Readonly<
  Partial<Record<CatalogTemplateId, readonly CatalogTemplateId[]>>
> = {
  "C-01": ["C-02", "C-09"],
  "C-02": ["C-09", "C-01"],
  "C-03": ["C-04", "C-09"],
  "C-04": ["C-03", "C-09"],
  "C-05": ["C-04", "C-09"],
  "C-06": ["C-07", "C-09"],
  "C-07": ["C-06", "C-09"],
  "C-08": ["C-01", "C-03"],
};

// --- The scope and the request ----------------------------------------------------

export interface CatalogScope {
  /** The page's active store, or null. */
  activeStoreId: string | null;
  /** `all` store access: only then may an empty store list be sent. */
  tenantWide: boolean;
  /** The server grant of a store-limited member. */
  grant: readonly string[];
}

/**
 * The stores the request names: the active store; else every store (empty list) for tenant-wide
 * access; else the member's grant. Undefined when nothing may be sent (no store known).
 */
export function catalogStoresOf(scope: CatalogScope): string[] | undefined {
  if (scope.activeStoreId !== null) return [scope.activeStoreId];
  if (scope.tenantWide) return [];
  return scope.grant.length > 0 ? [...scope.grant] : undefined;
}

export type CatalogChoice =
  | { kind: "template"; templateId: CatalogTemplateId }
  | { kind: "question"; question: string };

export interface Period {
  from: string;
  to: string;
}

/** The longest period of the new-barcodes question, in days (the contract's limit). */
const PERIOD_MAX_DAYS = 31;
const DAY_MS = 86_400_000;

/** The period fields matter to the new-barcodes chip and to a typed question, which may pick it. */
export function periodApplies(page: CatalogPage, choice: CatalogChoice | null): boolean {
  if (page.kind !== "products" || choice === null) return false;
  return choice.kind === "question" || choice.templateId === "C-05";
}

export type CatalogErrors = Partial<Record<"scope" | "choice" | "period", MessageKey>>;

function choiceError(choice: CatalogChoice | null): MessageKey | undefined {
  if (choice === null) return "aiManagerCatalog.error.noChoice";
  if (choice.kind === "template") return undefined;
  const length = choice.question.trim().length;
  if (length === 0) return "aiManagerCatalog.error.noChoice";
  return length > QUESTION_MAX ? "aiManagerCatalog.error.questionTooLong" : undefined;
}

function periodError(choice: CatalogChoice | null, period: Period): MessageKey | undefined {
  const required = choice?.kind === "template" && choice.templateId === "C-05";
  if (period.from === "" && period.to === "") {
    return required ? "aiManagerCatalog.error.periodNeeded" : undefined;
  }
  if (period.from === "" || period.to === "") return "aiManagerCatalog.error.periodNeeded";
  const days = (Date.parse(period.to) - Date.parse(period.from)) / DAY_MS + 1;
  // A NaN (not a date) fails both comparisons, so it is refused too.
  return days >= 1 && days <= PERIOD_MAX_DAYS ? undefined : "aiManagerCatalog.error.periodRange";
}

/** The contract's rules, checked before anything is sent (the server checks them again). */
export function validateCatalogAsk(
  page: CatalogPage,
  choice: CatalogChoice | null,
  scope: CatalogScope,
  period: Period,
): CatalogErrors {
  const errors: CatalogErrors = {};
  const problem = choiceError(choice);
  if (problem) errors.choice = problem;
  if (periodApplies(page, choice)) {
    const found = periodError(choice, period);
    if (found) errors.period = found;
  }
  if (catalogStoresOf(scope) === undefined) errors.scope = "aiManagerCatalog.error.noStore";
  return errors;
}

/** The request body; call only after `validateCatalogAsk` found nothing. The tenant is never sent. */
export function buildCatalogRequest(
  page: CatalogPage,
  choice: CatalogChoice,
  storeIds: string[],
  locale: "ar" | "en",
  period: Period,
): ManagerCatalogExplainRequest {
  const pick: Pick<ManagerCatalogExplainRequest, "templateId" | "question"> =
    choice.kind === "question"
      ? { question: choice.question.trim() }
      : { templateId: choice.templateId };
  const batch = page.kind === "import" ? { batchId: page.batchId } : {};
  const days =
    periodApplies(page, choice) && period.from !== "" && period.to !== ""
      ? { from: period.from, to: period.to }
      : {};
  return { ...pick, ...batch, ...days, storeIds, locale };
}

// --- Links ------------------------------------------------------------------------

export interface CatalogLink {
  route: string;
  labelKey: MessageKey;
}

const LINK_COPY: Readonly<Record<string, MessageKey>> = {
  "mcx.link.import_errors": "aiManagerCatalog.link.importErrors",
  "mcx.link.import_review": "aiManagerCatalog.link.importReview",
  "mcx.link.unknown_items": "aiManagerCatalog.link.unknownItems",
  "mcx.link.recon_backlog": "aiManagerCatalog.link.reconBacklog",
  "mcx.link.recon_run": "aiManagerCatalog.link.reconRun",
};

/** The only routes a server link may open: the Console screens the contract names. */
const LINK_ROUTES: readonly RegExp[] = [
  /^\/catalog\/import\/[0-9a-f-]+\/(validate\?status=error|review)$/i,
  /^\/unknown-items$/,
  /^\/product-reconciliation(\/runs\/[0-9a-f-]+)?$/i,
];

/** The links to show: a route and a label the Console knows. Anything else is dropped. */
export function safeLinks(links: unknown): CatalogLink[] {
  if (!Array.isArray(links)) return [];
  const out: CatalogLink[] = [];
  for (const link of links) {
    if (!isObject(link) || typeof link.route !== "string") continue;
    const labelKey = LINK_COPY[String(link.labelKey)];
    const route = link.route;
    if (labelKey && LINK_ROUTES.some((r) => r.test(route))) out.push({ route, labelKey });
  }
  return out;
}

// --- Outcomes -------------------------------------------------------------------

const REFUSAL_CODES: readonly CatalogRefusalCode[] = [
  "catalog_write_not_supported",
  "match_suggestion_not_supported",
  "medication_equivalence_refused",
  "source_not_permitted",
  "import_not_current",
  "batch_selection_required",
  "finance_source_absent",
  "forecast_not_supported",
  "unsupported_question",
];

export type CatalogOutcome = PanelOutcome<ManagerCatalogAnswer, CatalogRefusalCode> & {
  /** A write refusal names the screens where a person does it. */
  links?: CatalogLink[];
};

/** Maps a response to the panel's one state, for exactly the statuses the contract documents. */
export function classifyCatalog(result: RawResult): CatalogOutcome {
  const outcome = classifyPanel<ManagerCatalogAnswer, CatalogRefusalCode>(result, REFUSAL_CODES);
  if (outcome.kind !== "refusal" || !isObject(result.data)) return outcome;
  return { ...outcome, links: safeLinks(result.data.links) };
}

const UNAVAILABLE_KEYS = {
  system: "aiManagerCatalog.unavailable.system",
  optOutOwner: "aiManagerCatalog.unavailable.optOutOwner",
  quotaOwner: "aiManagerCatalog.unavailable.quotaOwner",
  generic: "aiManagerCatalog.unavailable.generic",
  genericOwner: "aiManagerCatalog.unavailable.genericOwner",
  retry: "aiManagerCatalog.error.generic",
} as const satisfies Record<UnavailableCopy, MessageKey>;

export function catalogUnavailableView(
  code: UnavailableCode,
  role: string,
): { messageKey: MessageKey; retry: boolean } {
  return unavailableViewOf(UNAVAILABLE_KEYS, code, role);
}

// --- Figures (no arithmetic) ----------------------------------------------------

const INSTANT_NAMES = new Set([
  "updated_at",
  "expires_at",
  "published_at",
  "encountered_at",
  "dismissed_at",
  "started_at",
  "finished_at",
]);

export type CatalogCellKind =
  | "state"
  | "unknown"
  | "untrusted"
  | "issue"
  | "store"
  | "count"
  | "instant"
  | "text";

/** How a cell is shown. The value is never recomputed; a missing value is Unknown, never zero. */
export function catalogCellKind(cell: CatalogTableCell, name: string): CatalogCellKind {
  if (cell.label !== undefined) return "state";
  if (cell.value === null) return "unknown";
  if (cell.untrusted === true) return "untrusted";
  if (name === "issue_code") return "issue";
  if (name === "store") return "store";
  // A version or a row number is a code, not a quantity: no digit grouping.
  if (name === "version" || name === "row_number") return "text";
  if (typeof cell.value === "number") return "count";
  return INSTANT_NAMES.has(name) ? "instant" : "text";
}

// --- Copy maps --------------------------------------------------------------------

/** The import screens' own issue lines, so both say the same thing about a code. */
export const ISSUE_COPY: Readonly<Record<string, MessageKey>> = Object.fromEntries(
  CATALOG_IMPORT_ISSUE_CODES.map((code) => [code, `catalogImport.issue.${code}` as MessageKey]),
);

const IMPORT_STATES = ["draft", "validated", "published", "cancelled", "expired"] as const;
const ROW_STATUSES = [
  "ready_create",
  "ready_update",
  "unchanged",
  "needs_review",
  "error",
  "excluded",
] as const;
const REVIEW_REASONS = [
  "ambiguous",
  "no_identifier",
  "sku_mismatch",
  "store_scoped_conflict",
  "possible_duplicate",
] as const;

const fromKeys = (prefix: string, names: readonly string[], key: string) =>
  names.map((n): [string, MessageKey] => [`${prefix}.${n}`, `${key}.${n}` as MessageKey]);

const MISMATCH_COPY = {
  match: "aiManagerCatalog.class.match",
  unmapped_dp2_product: "aiManagerCatalog.class.unmappedProduct",
  suggestion_unconfirmed: "aiManagerCatalog.class.suggestion",
  unmapped_erpnext_item: "aiManagerCatalog.class.unmappedItem",
  attribute_drift: "aiManagerCatalog.class.drift",
  sellable_state_divergence: "aiManagerCatalog.class.sellable",
} as const satisfies Record<string, MessageKey>;

/** The `<enum>.<value>` labels the pack builder sets (mcx.pack.ts STATE_ENUMS). */
export const CATALOG_STATE_COPY: Readonly<Record<string, MessageKey>> = Object.fromEntries([
  ["unknown_state", "aiManagerCatalog.state.unknown"],
  ...fromKeys("import_state", IMPORT_STATES, "catalogImport.state"),
  ["import_state.pending_approval", "aiManagerCatalog.state.pendingApproval"],
  ["import_state.approved", "aiManagerCatalog.state.approved"],
  ["import_mode.create", "aiManagerCatalog.state.mode.create"],
  ["import_mode.update", "aiManagerCatalog.state.mode.update"],
  ["import_mode.upsert", "aiManagerCatalog.state.mode.upsert"],
  ["flag.true", "aiManagerCatalog.state.yes"],
  ["flag.false", "aiManagerCatalog.state.no"],
  ...fromKeys("row_status", ROW_STATUSES, "catalogImport.status"),
  ...fromKeys("review_reason", REVIEW_REASONS, "catalogImport.review.reason"),
  ["identifier_type.barcode", "aiManagerCatalog.state.id.barcode"],
  ["identifier_type.sku", "aiManagerCatalog.state.id.sku"],
  ["identifier_type.plu", "aiManagerCatalog.state.id.plu"],
  ["identifier_type.supplier_code", "aiManagerCatalog.state.id.supplierCode"],
  ["identifier_type.external_pos_id", "aiManagerCatalog.state.id.externalPos"],
  ...Object.entries(MISMATCH_COPY).map(([k, v]): [string, MessageKey] => [
    `mismatch_class.${k}`,
    v,
  ]),
  ["run_status.running", "aiManagerCatalog.state.run.running"],
  ["run_status.completed", "aiManagerCatalog.state.run.completed"],
  ["run_status.failed", "aiManagerCatalog.state.run.failed"],
  ["view_status.available", "aiManagerCatalog.state.view.available"],
  ["view_status.unavailable", "aiManagerCatalog.state.view.unavailable"],
  ["view_status.partial", "aiManagerCatalog.state.view.partial"],
]);

/** Plain column and slot names (mcx.templates.ts). */
export const CATALOG_COLUMN_COPY: Readonly<Record<string, MessageKey>> = {
  publishable: "aiManagerCatalog.col.publishable",
  state: "aiManagerCatalog.col.state",
  mode: "aiManagerCatalog.col.mode",
  version: "aiManagerCatalog.col.version",
  data_row_count: "aiManagerCatalog.col.dataRows",
  updated_at: "aiManagerCatalog.col.updatedAt",
  expires_at: "aiManagerCatalog.col.expiresAt",
  published_at: "aiManagerCatalog.col.publishedAt",
  row_number: "aiManagerCatalog.col.rowNumber",
  status: "aiManagerCatalog.col.status",
  issue_code: "aiManagerCatalog.col.issue",
  review_reason: "aiManagerCatalog.col.reviewReason",
  product_name: "aiManagerCatalog.col.productName",
  rows_returned: "aiManagerCatalog.col.rowsReturned",
  store: "aiManagerCatalog.col.store",
  identifier_type: "aiManagerCatalog.col.identifierType",
  identifier_value: "aiManagerCatalog.col.identifierValue",
  encountered_at: "aiManagerCatalog.col.encounteredAt",
  dismissed_at: "aiManagerCatalog.col.dismissedAt",
  pending_rows: "aiManagerCatalog.col.pendingRows",
  new_in_period: "aiManagerCatalog.col.newInPeriod",
  store_count: "aiManagerCatalog.col.storeCount",
  erpnext_view_status: "aiManagerCatalog.col.erpView",
  started_at: "aiManagerCatalog.col.startedAt",
  finished_at: "aiManagerCatalog.col.finishedAt",
};

/** A keyed column is `<metric>.<key>`: the copy of the key, and what the metric wraps it in. */
export function keyedColumnOf(name: string): { wrap: MessageKey | null; key: MessageKey } | null {
  const dot = name.indexOf(".");
  if (dot < 0) return null;
  const metric = name.slice(0, dot);
  const value = name.slice(dot + 1);
  const mismatch = (MISMATCH_COPY as Readonly<Record<string, MessageKey>>)[value];
  const found = (wrap: MessageKey | null, key: MessageKey | undefined) =>
    key ? { wrap, key } : null;
  switch (metric) {
    case "counts":
      return found(null, CATALOG_STATE_COPY[`row_status.${value}`]);
    case "issues":
      return found(null, ISSUE_COPY[value]);
    case "review_reason":
      return found(null, CATALOG_STATE_COPY[`review_reason.${value}`]);
    case "class":
      return found(null, mismatch);
    case "summary":
      return found("aiManagerCatalog.col.summaryClass", mismatch);
    case "open":
      return found("aiManagerCatalog.col.openClass", mismatch);
    default:
      return null;
  }
}

export const CATALOG_STATEMENT_COPY: Readonly<Record<string, MessageKey>> = {
  "mcx.c01.publishable": "aiManagerCatalog.st.publishable",
  "mcx.c01.not_publishable": "aiManagerCatalog.st.notPublishable",
  "mcx.rows_shown": "aiManagerCatalog.st.rowsShown",
  "mcx.c04.none_found": "aiManagerCatalog.st.noneRecurring",
  "mcx.c07.no_run": "aiManagerCatalog.st.noRun",
  "mcx.c09.where_to_fix": "aiManagerCatalog.st.whereToFix",
};

export const CATALOG_NOTICE_COPY = {
  derived_count: "aiManagerCatalog.notice.derivedCount",
  queue_truncated: "aiManagerCatalog.notice.truncated",
  live_multi_page: "aiManagerCatalog.notice.livePages",
  tenant_wide_source: "aiManagerCatalog.notice.tenantWide",
  run_not_completed: "aiManagerCatalog.notice.runNotCompleted",
  erpnext_view_unavailable: "aiManagerCatalog.notice.erpUnavailable",
  erpnext_view_partial: "aiManagerCatalog.notice.erpPartial",
  result_state_live: "aiManagerCatalog.notice.liveResults",
  scan_count_unavailable: "aiManagerCatalog.notice.noScanCount",
  parameters_from_controls_only: "aiManagerCatalog.notice.controlsOnly",
} as const satisfies Record<CatalogAnswerNotice, MessageKey>;

export const CATALOG_DECLINE_COPY = {
  partial_data_not_conclusive: "aiManagerCatalog.decline.partial",
  causal_not_supported: "aiManagerCatalog.decline.causal",
} as const satisfies Record<CatalogAnswerDecline, MessageKey>;

export const CATALOG_GAP_COPY = {
  "CG-1": "aiManagerCatalog.gap.cg1",
  "CG-2": "aiManagerCatalog.gap.cg2",
  "CG-3": "aiManagerCatalog.gap.cg3",
  "CG-4": "aiManagerCatalog.gap.cg4",
  "CG-5": "aiManagerCatalog.gap.cg5",
  "CG-6": "aiManagerCatalog.gap.cg6",
  "CG-7": "aiManagerCatalog.gap.cg7",
  "CG-8": "aiManagerCatalog.gap.cg8",
} as const satisfies Record<CatalogSourceGap, MessageKey>;

export const CATALOG_REFUSAL_COPY = {
  catalog_write_not_supported: "aiManagerCatalog.refusal.write",
  match_suggestion_not_supported: "aiManagerCatalog.refusal.match",
  medication_equivalence_refused: "aiManagerCatalog.refusal.medication",
  source_not_permitted: "aiManagerCatalog.refusal.source",
  import_not_current: "aiManagerCatalog.refusal.importNotCurrent",
  batch_selection_required: "aiManagerCatalog.refusal.batchNeeded",
  finance_source_absent: "aiManagerCatalog.refusal.finance",
  forecast_not_supported: "aiManagerCatalog.refusal.forecast",
  unsupported_question: "aiManagerCatalog.refusal.unsupported",
} as const satisfies Record<CatalogRefusalCode, MessageKey>;

export const CATALOG_OPERATION_COPY = {
  consoleGetCatalogImport: "aiManagerCatalog.op.import",
  consoleListCatalogImportRows: "aiManagerCatalog.op.importRows",
  tenantAdminListUnknownItems: "aiManagerCatalog.op.unknownItems",
  listProductReconciliationBacklog: "aiManagerCatalog.op.backlog",
  listProductReconciliationRuns: "aiManagerCatalog.op.runs",
  getProductReconciliationRunResults: "aiManagerCatalog.op.runResults",
} as const satisfies Record<CatalogOperationId, MessageKey>;
