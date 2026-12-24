/**
 * RTV-64: the view model of the stock Ask/Explain panel (Manager Stock). Pure, no React.
 *
 *  - NO ARITHMETIC ON FIGURES. A quantity, count or instant is what the server returned; a missing
 *    value is a word, never zero, and the days left of an untrusted figure are "not reliable yet".
 *  - SCOPE FROM THE PAGE ONLY. The store is the page's own, else the one the caller is limited to,
 *    else the active one; the product comes from the product page's route. The question text only
 *    selects a template and is never parsed here.
 *  - READ ONLY. The panel orders, moves, counts and corrects nothing.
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
  ManagerStockAnswer,
  ManagerStockExplainRequest,
  StockAnswerDecline,
  StockAnswerNotice,
  StockOperationId,
  StockRefusalCode,
  StockSourceGap,
  StockTableCell,
  StockTemplateId,
} from "@/lib/ai-manager-stock-queries";
import { movementKey, untrustedReasonKey } from "@/lib/stockWhyLogic";

// --- Access ---------------------------------------------------------------------

export const MANAGER_STOCK_FEATURE_ID = "ai.manager_stock.ask_explain";

const ASK_ROLES: readonly string[] = ["owner", "tenant_admin", "store_manager"];

interface AccessContext {
  user?: { is_platform_admin?: boolean } | null;
  active_role_code?: string | null;
}

/** The membership role that may see the panel, or null. A platform admin never gets it. */
export function stockAskRoleOf(context: AccessContext | null | undefined): string | null {
  if (context?.user?.is_platform_admin === true || isPlatformAdminRole(context)) return null;
  const role = context?.active_role_code ?? "";
  return ASK_ROLES.includes(role) ? role : null;
}

// --- Where the panel is, and its questions ----------------------------------------

/** The page's own store and product, when it is about one. A product always comes with its store. */
export interface StockAskPage {
  storeId: string | null;
  productId: string | null;
}

interface StockChip {
  id: StockTemplateId;
  labelKey: MessageKey;
}

const PRODUCT_CHIPS: readonly StockChip[] = [
  { id: "ST-01", labelKey: "aiManagerStock.chip.ST01" },
  { id: "ST-05", labelKey: "aiManagerStock.chip.ST05" },
];
const LIST_CHIPS: readonly StockChip[] = [
  { id: "ST-02", labelKey: "aiManagerStock.chip.ST02" },
  { id: "ST-03", labelKey: "aiManagerStock.chip.ST03" },
  { id: "ST-04", labelKey: "aiManagerStock.chip.ST04" },
  { id: "ST-05", labelKey: "aiManagerStock.chip.ST05" },
];

/** "Why is it running out" needs one product at one store, so only a product page offers it. */
export const stockChipsFor = (page: StockAskPage): readonly StockChip[] =>
  page.productId === null ? LIST_CHIPS : PRODUCT_CHIPS;

/** RTV-78: what is worth asking after each answer; none needs a scope the answered question did not. */
export const STOCK_NEXT: Readonly<Partial<Record<StockTemplateId, readonly StockTemplateId[]>>> = {
  "ST-01": ["ST-05"],
  "ST-02": ["ST-04", "ST-03", "ST-05"],
  "ST-03": ["ST-02", "ST-04"],
  "ST-04": ["ST-02", "ST-05"],
  "ST-05": ["ST-04", "ST-02"],
};

// --- The scope and the request ----------------------------------------------------

export interface StockScope {
  /** The one store the server narrows this caller to, or null. */
  onlyStoreId: string | null;
  activeStoreId: string | null;
  /** `all` store access: only then may an empty store list be sent. */
  tenantWide: boolean;
  /** The server grant of a store-limited member. */
  grant: readonly string[];
}

/**
 * The at most one store the request names; empty for every store of a tenant-wide caller. Undefined
 * when the caller has to select a store first (several stores, none selected): the server answers
 * for one store or for all of the business, never for a list.
 */
export function stockStoresOf(page: StockAskPage, scope: StockScope): string[] | undefined {
  const one = page.storeId ?? scope.onlyStoreId ?? scope.activeStoreId;
  if (one !== null) return [one];
  if (scope.tenantWide) return [];
  return scope.grant.length === 1 ? [...scope.grant] : undefined;
}

export type StockChoice =
  | { kind: "template"; templateId: StockTemplateId }
  | { kind: "question"; question: string };

export type StockErrors = Partial<Record<"scope" | "choice", MessageKey>>;

function choiceError(choice: StockChoice | null): MessageKey | undefined {
  if (choice?.kind === "template") return undefined;
  const length = choice?.question.trim().length ?? 0;
  if (length === 0) return "aiManagerStock.error.noChoice";
  return length > QUESTION_MAX ? "aiManagerStock.error.questionTooLong" : undefined;
}

/** The contract's rules, checked before anything is sent (the server checks them again). */
export function validateStockAsk(
  choice: StockChoice | null,
  stores: readonly string[] | undefined,
): StockErrors {
  const errors: StockErrors = {};
  const problem = choiceError(choice);
  if (problem) errors.choice = problem;
  if (stores === undefined) errors.scope = "aiManagerStock.error.selectStore";
  return errors;
}

/** The request body; call only after `validateStockAsk` found nothing. The tenant is never sent. */
export function buildStockRequest(
  page: StockAskPage,
  choice: StockChoice,
  storeIds: string[],
  locale: "ar" | "en",
): ManagerStockExplainRequest {
  return {
    ...(choice.kind === "question"
      ? { question: choice.question.trim() }
      : { templateId: choice.templateId }),
    ...(page.productId === null ? {} : { productId: page.productId }),
    storeIds,
    locale,
  };
}

// --- Outcomes -------------------------------------------------------------------

export const STOCK_REFUSAL_COPY = {
  misconduct_attribution_not_supported: "aiManagerStock.refusal.misconduct",
  write_action_not_supported: "aiManagerStock.refusal.write",
  medication_equivalence_refused: "aiManagerStock.refusal.medication",
  stock_value_not_supported: "aiManagerStock.refusal.value",
  forecast_not_supported: "aiManagerStock.refusal.forecast",
  product_and_store_required: "aiManagerStock.refusal.productNeeded",
  unsupported_question: "aiManagerStock.refusal.unsupported",
} as const satisfies Record<StockRefusalCode, MessageKey>;

export type StockOutcome = PanelOutcome<ManagerStockAnswer, StockRefusalCode>;

/** Maps a response to the panel's one state, for exactly the statuses the contract documents. */
export const classifyStock = (result: RawResult): StockOutcome =>
  classifyPanel<ManagerStockAnswer, StockRefusalCode>(
    result,
    Object.keys(STOCK_REFUSAL_COPY) as StockRefusalCode[],
  );

const UNAVAILABLE_KEYS = {
  system: "aiManagerStock.unavailable.system",
  optOutOwner: "aiManagerStock.unavailable.optOutOwner",
  quotaOwner: "aiManagerStock.unavailable.quotaOwner",
  generic: "aiManagerStock.unavailable.generic",
  genericOwner: "aiManagerStock.unavailable.genericOwner",
  retry: "aiManagerStock.error.generic",
} as const satisfies Record<UnavailableCopy, MessageKey>;

export const stockUnavailableView = (code: UnavailableCode, role: string) =>
  unavailableViewOf(UNAVAILABLE_KEYS, code, role);

// --- Figures (no arithmetic) ----------------------------------------------------

export type StockCellKind = "state" | "untrusted" | "store" | "count" | "instant" | "quantity";

const INSTANTS: readonly string[] = ["last_counted_at", "last_delivery_at"];

/** How a cell that has a value is shown. The value is never recomputed. */
export function stockCellKind(cell: StockTableCell, name: string): StockCellKind {
  if (cell.label !== undefined) return "state";
  if (cell.untrusted === true) return "untrusted";
  if (name === "store") return "store";
  if (typeof cell.value === "number") return "count";
  return INSTANTS.includes(name) ? "instant" : "quantity";
}

/** The word of a missing value: never zero, never blank. */
export function stockMissingKey(name: string, columns: readonly string[] = []): MessageKey {
  switch (name) {
    // The answer lists a reason beside a product only when its figure is not to be relied on.
    case "days_left":
      return columns.includes("reason") ? "stockWhy.notReliable" : "aiManagerStock.figure.unknown";
    case "last_counted_at":
      return "stockWhy.lastCounted.never";
    case "critical_level":
    case "unit":
      return "aiManagerStock.figure.notSet";
    case "quantity":
    case "reason":
      return "aiManagerStock.figure.none";
    default:
      return "aiManagerStock.figure.unknown";
  }
}

/** The copy of a `<enum>.<value>` label (`mst.pack.ts` STATE_ENUMS); an unknown one is never good news. */
export function stockStateKey(label: string): MessageKey {
  const [vocabulary = "", value = ""] = label.split(".");
  if (vocabulary === "trust_reason") return untrustedReasonKey(value);
  if (vocabulary === "movement_kind") return movementKey(value);
  return STATE_COPY[label] ?? "aiManagerStock.state.unknown";
}

// --- Copy maps --------------------------------------------------------------------

const STATE_COPY: Readonly<Record<string, MessageKey>> = {
  "trust_state.trusted": "aiManagerStock.state.trusted",
  "trust_state.not_trusted": "stockWhy.notReliable",
  "cause.selling_faster": "aiManagerStock.cause.sellingFaster",
  "cause.transferred_out": "aiManagerStock.cause.transferredOut",
  "cause.returned_to_supplier": "aiManagerStock.cause.returnedToSupplier",
  "cause.corrected_down": "aiManagerStock.cause.correctedDown",
  "cause.sold_more_than_received": "aiManagerStock.cause.soldMore",
  "cause.no_delivery": "aiManagerStock.cause.noDelivery",
  "delivery_source.supplier": "aiManagerStock.state.supplier",
  "delivery_source.transfer": "aiManagerStock.state.transfer",
  "band.critical": "aiManagerStock.state.critical",
  "band.low": "aiManagerStock.state.low",
};

/** Plain column and slot names (`mst.templates.ts`). */
export const STOCK_COLUMN_COPY: Readonly<Record<string, MessageKey>> = {
  product: "aiManagerStock.col.product",
  store: "stockWhy.store",
  unit: "aiManagerStock.col.unit",
  on_hand: "stockWhy.onHand",
  inbound: "stockWhy.inbound",
  units_sold: "stockWhy.sold",
  sold_per_day: "stockWhy.velocity",
  days_left: "stockWhy.cover",
  reason: "aiManagerStock.col.reason",
  last_counted_at: "stockWhy.lastCounted",
  from: "aiManagerStock.col.from",
  to: "aiManagerStock.col.to",
  cause: "stockWhy.causes",
  quantity: "aiManagerStock.col.quantity",
  "last_7_days.units_sold": "aiManagerStock.col.soldLast7",
  "last_7_days.sold_per_day": "stockWhy.pace.last7",
  "previous_21_days.units_sold": "aiManagerStock.col.soldPrevious21",
  "previous_21_days.sold_per_day": "stockWhy.pace.previous21",
  last_delivery_at: "stockWhy.lastDelivery",
  delivery_source: "aiManagerStock.col.deliverySource",
  movement: "aiManagerStock.col.movement",
  count: "aiManagerStock.col.entries",
  asked_but_unavailable: "stockWhy.asked",
  covered_days: "aiManagerStock.col.coveredDays",
  suggested: "aiManagerStock.col.suggested",
  target_days: "aiManagerStock.col.targetDays",
  evaluated: "aiManagerStock.col.evaluated",
  below_level: "aiManagerStock.col.belowLevel",
  critical: "aiManagerStock.col.critical",
  never_recorded: "aiManagerStock.col.neverRecorded",
  below_zero: "aiManagerStock.col.belowZero",
  reorder_level: "aiManagerStock.col.reorderLevel",
  critical_level: "aiManagerStock.col.criticalLevel",
  band: "aiManagerStock.col.band",
  trust: "aiManagerStock.col.trust",
};

export const STOCK_STATEMENT_COPY: Readonly<Record<string, MessageKey>> = {
  "mst.st01.not_trusted": "stockWhy.untrusted.title",
  "mst.st01.days_left": "aiManagerStock.st.daysLeft",
  "mst.st01.no_recent_sales": "aiManagerStock.st.noRecentSales",
  "mst.st01.stock_unknown": "aiManagerStock.st.stockUnknown",
  "mst.st01.no_cause_recorded": "aiManagerStock.st.noCause",
  "mst.st02.to_reorder": "aiManagerStock.st.toReorder",
  "mst.st02.none": "aiManagerStock.st.nothingToReorder",
  "mst.st02.none_in_rows_read": "aiManagerStock.st.nothingToReorderRead",
  "mst.st02.cannot_say": "aiManagerStock.st.cannotSay",
  "mst.st02.pace_unknown": "aiManagerStock.st.paceUnknown",
  "mst.st03.below_level": "aiManagerStock.st.belowLevel",
  "mst.st03.none_recorded_below": "aiManagerStock.st.noneBelow",
  "mst.st03.some_not_listed": "aiManagerStock.st.someNotListed",
  "mst.st03.no_levels_set": "aiManagerStock.st.noLevels",
  "mst.st04.cannot_trust": "aiManagerStock.st.cannotTrust",
  "mst.st04.none": "aiManagerStock.st.allTrusted",
  "mst.st04.none_in_rows_read": "aiManagerStock.st.allTrustedRead",
  "mst.st05.freshness": "aiManagerStock.st.freshness",
};

export const STOCK_NOTICE_COPY = {
  received_only: "aiManagerStock.notice.receivedOnly",
  figure_not_trusted: "aiManagerStock.notice.notTrusted",
  sales_do_not_lower_stock: "stockWhy.salesOff",
  store_local_days: "aiManagerStock.notice.storeDays",
  short_history: "aiManagerStock.notice.shortHistory",
  other_units_not_counted: "aiManagerStock.notice.otherUnits",
  pace_may_understate: "aiManagerStock.notice.understate",
  truncated_list: "aiManagerStock.notice.truncated",
  parameters_from_controls_only: "aiManagerStock.notice.controlsOnly",
} as const satisfies Record<StockAnswerNotice, MessageKey>;

export const STOCK_DECLINE_COPY = {
  partial_data_not_conclusive: "aiManagerStock.decline.partial",
  causal_not_supported: "aiManagerStock.decline.causal",
} as const satisfies Record<StockAnswerDecline, MessageKey>;

export const STOCK_GAP_COPY = {
  terminals_may_hold_unsent_sales: "aiManagerStock.gap.terminals",
  supplier_orders_and_lead_times_not_counted: "aiManagerStock.gap.supplierOrders",
  only_products_sold_or_in_stock: "aiManagerStock.gap.soldOrInStock",
  only_products_with_a_reorder_level: "aiManagerStock.gap.withLevel",
  trust_only_for_listed: "aiManagerStock.gap.trustListed",
} as const satisfies Record<StockSourceGap, MessageKey>;

export const STOCK_OPERATION_COPY = {
  consoleGetReorderExplanation: "aiManagerStock.op.explanation",
  consoleListReorderSuggestions: "aiManagerStock.op.reorder",
  consoleListLowStock: "aiManagerStock.op.lowStock",
} as const satisfies Record<StockOperationId, MessageKey>;
