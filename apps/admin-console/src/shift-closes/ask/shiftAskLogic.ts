/**
 * RT-1849 (RT-1831 A5a): the view model of the Manager Shift & Cash Ask/Explain panel.
 *
 * Pure functions, no React. The same two rules as the Manager Sales panel:
 *
 *  - NO ARITHMETIC ON FIGURES. A figure is the string or integer the server returned; a variance is
 *    shown signed exactly as recorded, with the direction label the server read from the sign.
 *  - SCOPE FROM CONTROLS ONLY. Stores and the day come from the panel's controls, the shift from
 *    the page route; the question text only selects a template. A refused text that is only a day
 *    or a store of the caller moves the controls themselves (RTV-114), and is not sent as scope.
 *
 * The server stays the authority: any store outside the caller's scope is its non-disclosing 404,
 * and open shifts for a caller who may not read them are its refusal. The client rules below only
 * avoid sending a request the contract already says it will refuse.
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
  ManagerShiftAnswer,
  ManagerShiftExplainRequest,
  ShiftAnswerDecline,
  ShiftAnswerNotice,
  ShiftDateRef,
  ShiftOperationId,
  ShiftRefusalCode,
  ShiftSourceGap,
  ShiftTableCell,
  ShiftTemplateId,
} from "@/lib/ai-manager-shift-queries";
import { type NamedPeriod, periodRange, storeNamed, todayOf } from "@/lib/ask-follow-up";

// --- Access ---------------------------------------------------------------------

export const MANAGER_SHIFT_FEATURE_ID = "ai.manager_shift.ask_explain";
const SHIFT_ASK_ROLES: readonly string[] = ["owner", "tenant_admin", "store_manager"];
const OPEN_SHIFT_ROLES: readonly string[] = ["owner", "tenant_admin"];

interface AccessContext {
  user?: { is_platform_admin?: boolean } | null;
  active_role_code?: string | null;
}

/** The membership role that may see the panel, or null. A platform admin never gets it. */
export function shiftAskRoleOf(context: AccessContext | null | undefined): string | null {
  if (context?.user?.is_platform_admin === true || isPlatformAdminRole(context)) return null;
  const role = context?.active_role_code ?? "";
  return SHIFT_ASK_ROLES.includes(role) ? role : null;
}

/** Open shifts (T-S5, T-S6): owner or tenant_admin WITH all-store access (the reads' own gate). */
export function openShiftsAllowed(role: string, tenantWide: boolean): boolean {
  return tenantWide && OPEN_SHIFT_ROLES.includes(role);
}

// --- Chips ----------------------------------------------------------------------

export interface ShiftChip {
  id: ShiftTemplateId;
  labelKey: MessageKey;
}

/** On a close detail page: the close itself and why it may not be final. */
const DETAIL_CHIPS: readonly ShiftChip[] = [
  { id: "T-S1", labelKey: "aiManagerShift.chip.TS1" },
  { id: "T-S8", labelKey: "aiManagerShift.chip.TS8" },
];

/** On the list: closes of a day, over the limit, forced, freshness; open shifts when allowed. T-S7 is disabled server-side. */
const LIST_CHIPS: readonly ShiftChip[] = [
  { id: "T-S2", labelKey: "aiManagerShift.chip.TS2" },
  { id: "T-S3", labelKey: "aiManagerShift.chip.TS3" },
  { id: "T-S4", labelKey: "aiManagerShift.chip.TS4" },
  { id: "T-S8", labelKey: "aiManagerShift.chip.TS8" },
];
const OPEN_CHIPS: readonly ShiftChip[] = [
  { id: "T-S5", labelKey: "aiManagerShift.chip.TS5" },
  { id: "T-S6", labelKey: "aiManagerShift.chip.TS6" },
];

export function chipsFor(shift: ShiftOnPage | null, openAllowed: boolean): readonly ShiftChip[] {
  if (shift) return DETAIL_CHIPS;
  return openAllowed ? [...LIST_CHIPS, ...OPEN_CHIPS] : LIST_CHIPS;
}

/** RTV-78: what is worth asking after each answer; none needs a scope the answered question did not. */
export const SHIFT_NEXT: Readonly<Partial<Record<ShiftTemplateId, readonly ShiftTemplateId[]>>> = {
  "T-S1": ["T-S8"],
  "T-S2": ["T-S3", "T-S4", "T-S8"],
  "T-S3": ["T-S4", "T-S2"],
  "T-S4": ["T-S3", "T-S2"],
  "T-S5": ["T-S8"],
  "T-S6": ["T-S2", "T-S8"],
};

// --- Controls and the request ---------------------------------------------------

/** The contract's `storeIds` maxItems. */
const STORES_MAX = 20;

export interface StoreOption {
  id: string;
  name?: string;
  /** IANA zone of the store: an instant of that store is shown in its own local time. */
  timezone?: string | null;
}

/** The close of a detail page: its id and its store, from the route and the close read. */
export interface ShiftOnPage {
  shiftId: string;
  storeId: string;
}

export type DayChoice = "today" | "yesterday" | "date";

export interface ShiftControls {
  pickedStoreIds: readonly string[];
  day: DayChoice;
  /** `YYYY-MM-DD`, used when `day` is `date`. */
  date: string;
  locale: "ar" | "en";
}

export type ShiftChoice =
  | { kind: "template"; templateId: ShiftTemplateId }
  | { kind: "question"; question: string };

export type ShiftErrors = Partial<Record<"stores" | "date" | "choice", MessageKey>>;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Templates the server answers over every store of the scope when no store is picked. */
const SCOPE_WIDE: readonly ShiftTemplateId[] = ["T-S5", "T-S8"];

function choiceError(choice: ShiftChoice | null): MessageKey | undefined {
  if (choice === null) return "aiManagerShift.error.noChoice";
  if (choice.kind === "template") return undefined;
  const length = choice.question.trim().length;
  if (length === 0) return "aiManagerShift.error.noChoice";
  return length > QUESTION_MAX ? "aiManagerShift.error.questionTooLong" : undefined;
}

function storesError(
  picked: readonly string[],
  choice: ShiftChoice | null,
  tenantWide: boolean,
): MessageKey | undefined {
  if (picked.length > STORES_MAX) return "aiManagerShift.error.tooManyStores";
  const template = choice?.kind === "template" ? choice.templateId : null;
  if (template === "T-S6" && picked.length !== 1) return "aiManagerShift.error.oneStore";
  if (picked.length > 0) return undefined;
  // An empty list means every store of the scope: only a tenant-wide caller may send it, and the
  // closes templates (T-S2 .. T-S4) always need explicit stores.
  const scopeWide = template === null || SCOPE_WIDE.includes(template);
  return tenantWide && scopeWide ? undefined : "aiManagerShift.error.noStore";
}

/** The contract's rules, checked before anything is sent (the server checks them again). */
export function validateShiftAsk(
  controls: ShiftControls,
  choice: ShiftChoice | null,
  shift: ShiftOnPage | null,
  tenantWide: boolean,
): ShiftErrors {
  const errors: ShiftErrors = {};
  const choiceProblem = choiceError(choice);
  if (choiceProblem) errors.choice = choiceProblem;
  if (shift) return errors;
  const storesProblem = storesError(controls.pickedStoreIds, choice, tenantWide);
  if (storesProblem) errors.stores = storesProblem;
  if (controls.day === "date" && !ISO_DATE.test(controls.date))
    errors.date = "aiManagerShift.error.date";
  return errors;
}

/** The open shifts questions: always as of now, never of a day. */
const OPEN_NOW: readonly ShiftTemplateId[] = OPEN_CHIPS.map((chip) => chip.id);

/** What a follow-up asks: the controls to move and the question to ask with them, or a reason. */
type ShiftStep = { patch: Partial<ShiftControls>; ask: ShiftTemplateId } | { hint: MessageKey };

function dayStep(period: NamedPeriod, last: ShiftTemplateId, today: string): ShiftStep {
  if (OPEN_NOW.includes(last)) return { hint: "aiManagerShift.followUp.openNow" };
  if (period === "today" || period === "yesterday") return { patch: { day: period }, ask: last };
  if (period !== "day_before_yesterday") return { hint: "aiManagerShift.followUp.oneDay" };
  const { from: date } = periodRange(period, today);
  return { patch: { day: "date", date }, ask: last };
}

function storeStep(
  store: string,
  last: ShiftTemplateId,
  stores: readonly StoreOption[],
  tenantWide: boolean,
): ShiftStep {
  const openNow = OPEN_NOW.includes(last);
  if (store !== "all") return { patch: { pickedStoreIds: [store] }, ask: openNow ? "T-S6" : last };
  const ask = openNow ? "T-S5" : last;
  const scopeWide = tenantWide && SCOPE_WIDE.includes(ask);
  return { patch: { pickedStoreIds: scopeWide ? [] : stores.map((s) => s.id) }, ask };
}

/** RTV-114: what a short follow-up asks of the last answer; null when its words name nothing here. */
export function followUpShift(
  { said, period, last }: { said: string; period: NamedPeriod | undefined; last: ShiftTemplateId },
  controls: ShiftControls,
  stores: readonly StoreOption[],
  tenantWide: boolean,
  now?: Date,
): ShiftStep | null {
  if (period) return dayStep(period, last, todayOf(stores, controls.pickedStoreIds, now));
  const store = storeNamed(said, stores);
  return store === undefined ? null : storeStep(store, last, stores, tenantWide);
}

function dateRefOf(controls: ShiftControls): ShiftDateRef {
  return controls.day === "date" ? { date: controls.date } : controls.day;
}

/**
 * The request body. On a close detail page the scope is that close's store and the close itself
 * (`T-S1`); elsewhere the picked stores and the day. The tenant is never sent.
 */
export function buildShiftRequest(
  controls: ShiftControls,
  choice: ShiftChoice,
  shift: ShiftOnPage | null,
): ManagerShiftExplainRequest {
  const pick: Pick<ManagerShiftExplainRequest, "templateId" | "question"> =
    choice.kind === "question"
      ? { question: choice.question.trim() }
      : { templateId: choice.templateId };
  if (shift)
    return { ...pick, storeIds: [shift.storeId], shiftId: shift.shiftId, locale: controls.locale };
  return {
    ...pick,
    storeIds: [...controls.pickedStoreIds],
    dateRef: dateRefOf(controls),
    locale: controls.locale,
  };
}

// --- Outcomes -------------------------------------------------------------------

const REFUSAL_CODES: readonly ShiftRefusalCode[] = [
  "misconduct_attribution_not_supported",
  "write_action_not_supported",
  "open_shifts_not_available_for_role",
  "forecast_not_supported",
  "unsupported_question",
];

export type ShiftOutcome = PanelOutcome<ManagerShiftAnswer, ShiftRefusalCode>;

/** Maps a response to the panel's one state, for exactly the statuses the contract documents. */
export function classifyShift(result: RawResult): ShiftOutcome {
  return classifyPanel<ManagerShiftAnswer, ShiftRefusalCode>(result, REFUSAL_CODES);
}

const UNAVAILABLE_KEYS = {
  system: "aiManagerShift.unavailable.system",
  optOutOwner: "aiManagerShift.unavailable.optOutOwner",
  quotaOwner: "aiManagerShift.unavailable.quotaOwner",
  generic: "aiManagerShift.unavailable.generic",
  genericOwner: "aiManagerShift.unavailable.genericOwner",
  retry: "aiManagerShift.error.generic",
} as const satisfies Record<UnavailableCopy, MessageKey>;

/** The copy of an `unavailable` code, and whether it is a retryable failure. */
export function shiftUnavailableView(
  code: UnavailableCode,
  role: string,
): { messageKey: MessageKey; retry: boolean } {
  return unavailableViewOf(UNAVAILABLE_KEYS, code, role);
}

// --- Figures (no arithmetic) ----------------------------------------------------

/** Columns and slots that hold a recorded amount: shown exactly as received, left to right. */
const AMOUNT_NAMES = new Set([
  "opening_float",
  "cash_sales_total",
  "cash_refunds_total",
  "pay_in_total",
  "pay_out_total",
  "expected_cash",
  "counted_cash",
  "variance",
  "limit_amount",
  "amount",
]);
const INSTANT_NAMES = new Set(["closed_at", "opened_at", "received_at", "evaluated_at"]);

export type ShiftCellKind =
  | "unknown"
  | "state"
  | "store"
  | "amount"
  | "instant"
  | "date"
  | "count"
  | "text";

/** How a cell is shown. The value is never recomputed; a missing value is Unknown, never zero. */
export function shiftCellKind(cell: ShiftTableCell, name: string): ShiftCellKind {
  if (cell.label !== undefined) return "state";
  if (cell.value === null) return "unknown";
  if (typeof cell.value === "number") return "count";
  if (name === "store") return "store";
  if (AMOUNT_NAMES.has(name)) return "amount";
  if (INSTANT_NAMES.has(name)) return "instant";
  return name === "local_date" || ISO_DATE.test(cell.value) ? "date" : "text";
}

// --- Copy maps --------------------------------------------------------------------

/** The `<enum>.<value>` labels the pack builder sets (msh.pack.ts), and `unknown_state`. */
export const STATE_COPY: Readonly<Record<string, MessageKey>> = {
  unknown_state: "aiManagerShift.state.unknown",
  "close_kind.normal": "aiManagerShift.state.closeKind.normal",
  "close_kind.forced": "aiManagerShift.state.closeKind.forced",
  "tri_state.yes": "aiManagerShift.state.yes",
  "tri_state.no": "aiManagerShift.state.no",
  "tri_state.unknown": "aiManagerShift.state.unknown",
  "approver_check.not_applicable": "aiManagerShift.state.approver.notApplicable",
  "approver_check.verified": "aiManagerShift.state.approver.verified",
  "approver_check.unverified": "aiManagerShift.state.approver.unverified",
  "policy_mode.none": "aiManagerShift.state.policy.none",
  "policy_mode.limit": "aiManagerShift.state.policy.limit",
  "variance_direction.shortage": "aiManagerShift.state.direction.shortage",
  "variance_direction.overage": "aiManagerShift.state.direction.overage",
  "variance_direction.no_difference": "aiManagerShift.state.direction.noDifference",
  "flag.true": "aiManagerShift.state.yes",
  "flag.false": "aiManagerShift.state.no",
  "movement_kind.pay_in": "aiManagerShift.state.movement.payIn",
  "movement_kind.pay_out": "aiManagerShift.state.movement.payOut",
  "reason_code.bank_drop": "aiManagerShift.state.reason.bankDrop",
  "reason_code.float_top_up": "aiManagerShift.state.reason.floatTopUp",
  "reason_code.petty_expense": "aiManagerShift.state.reason.pettyExpense",
  "reason_code.other": "aiManagerShift.state.reason.other",
  "shift_source.cash_up": "aiManagerShift.state.source.cashUp",
  "shift_source.legacy": "aiManagerShift.state.source.legacy",
};

/** Column and slot names (msh.templates.ts). A name not listed is shown as machine text. */
export const SHIFT_COLUMN_COPY: Readonly<Record<string, MessageKey>> = {
  store: "aiManagerShift.col.store",
  closed_at: "aiManagerShift.col.closedAt",
  opened_at: "aiManagerShift.col.openedAt",
  received_at: "aiManagerShift.col.receivedAt",
  close_kind: "aiManagerShift.col.closeKind",
  currency: "aiManagerShift.col.currency",
  opening_float: "aiManagerShift.col.openingFloat",
  cash_sales_total: "aiManagerShift.col.cashSales",
  cash_refunds_total: "aiManagerShift.col.cashRefunds",
  pay_in_total: "aiManagerShift.col.payIn",
  pay_out_total: "aiManagerShift.col.payOut",
  expected_cash: "aiManagerShift.col.expectedCash",
  counted_cash: "aiManagerShift.col.countedCash",
  variance: "aiManagerShift.col.variance",
  variance_direction: "aiManagerShift.col.direction",
  direction: "aiManagerShift.col.direction",
  approval_required_by_policy: "aiManagerShift.col.approvalRequired",
  approval_missing: "aiManagerShift.col.approvalMissing",
  approver_check: "aiManagerShift.col.approverCheck",
  forced_reason_recorded: "aiManagerShift.col.forcedReason",
  sale_count: "aiManagerShift.col.saleCount",
  policy_mode: "aiManagerShift.col.policyMode",
  limit_amount: "aiManagerShift.col.limitAmount",
  limit_currency: "aiManagerShift.col.limitCurrency",
  movement_kind: "aiManagerShift.col.movementKind",
  reason_code: "aiManagerShift.col.reason",
  amount: "aiManagerShift.col.amount",
  open_shift_count: "aiManagerShift.col.openShifts",
  stale_shift_count: "aiManagerShift.col.staleShifts",
  eligible_shift_count: "aiManagerShift.col.eligibleShifts",
  stale_threshold_minutes: "aiManagerShift.col.staleThreshold",
  truncated: "aiManagerShift.col.truncated",
  age_minutes: "aiManagerShift.col.ageMinutes",
  source: "aiManagerShift.col.source",
  stale: "aiManagerShift.col.stale",
  eligible: "aiManagerShift.col.eligible",
  local_date: "aiManagerShift.col.localDate",
  evaluated_at: "aiManagerShift.col.evaluatedAt",
};

/** Statement keys (msh.templates.ts): one sentence each; the slots follow as rows. */
export const STATEMENT_COPY: Readonly<Record<string, MessageKey>> = {
  "msh.ts1.variance.shortage": "aiManagerShift.st.ts1Shortage",
  "msh.ts1.variance.overage": "aiManagerShift.st.ts1Overage",
  "msh.ts1.variance.no_difference": "aiManagerShift.st.ts1NoDifference",
  "msh.ts1.policy_unknown": "aiManagerShift.st.ts1PolicyUnknown",
  "msh.ts2.closes_on": "aiManagerShift.st.closesOn",
  "msh.ts3.closes_on": "aiManagerShift.st.overBandOn",
  "msh.ts4.closes_on": "aiManagerShift.st.forcedOn",
  "msh.ts2.none_received": "aiManagerShift.st.noneReceived",
  "msh.ts3.none_received": "aiManagerShift.st.noneOverBand",
  "msh.ts4.none_received": "aiManagerShift.st.noneForced",
  "msh.ts5.as_of": "aiManagerShift.st.openSummary",
  "msh.ts6.open": "aiManagerShift.st.openStore",
  "msh.ts6.none_open": "aiManagerShift.st.noneOpen",
  "msh.ts8.freshness": "aiManagerShift.st.freshness",
};

export const SHIFT_NOTICE_COPY = {
  received_only: "aiManagerShift.notice.receivedOnly",
  close_may_be_pending: "aiManagerShift.notice.closeMayBePending",
  pos_clock: "aiManagerShift.notice.posClock",
  local_date_window: "aiManagerShift.notice.localDateWindow",
  policy_unknown: "aiManagerShift.notice.policyUnknown",
  policy_flagged: "aiManagerShift.notice.policyFlagged",
  approver_check_pending: "aiManagerShift.notice.approverCheckPending",
  forced_close: "aiManagerShift.notice.forcedClose",
  open_shift_server_view: "aiManagerShift.notice.openShiftServerView",
  truncated_list: "aiManagerShift.notice.truncatedList",
  multi_currency: "aiManagerShift.notice.multiCurrency",
  legacy_shift: "aiManagerShift.notice.legacyShift",
  parameters_from_controls_only: "aiManagerShift.notice.controlsOnly",
  includes_closes_received_by: "aiManagerShift.notice.receivedBy",
} as const satisfies Record<ShiftAnswerNotice, MessageKey>;

export const SHIFT_DECLINE_COPY = {
  causal_not_supported: "aiManagerShift.decline.causal",
  partial_data_not_conclusive: "aiManagerShift.decline.partial",
  person_not_named: "aiManagerShift.decline.personNotNamed",
} as const satisfies Record<ShiftAnswerDecline, MessageKey>;

export const SHIFT_GAP_COPY = {
  "SG-1": "aiManagerShift.gap.sg1",
  "SG-2": "aiManagerShift.gap.sg2",
  "SG-3": "aiManagerShift.gap.sg3",
  "SG-4": "aiManagerShift.gap.sg4",
  "SG-5": "aiManagerShift.gap.sg5",
  "SG-6": "aiManagerShift.gap.sg6",
  "SG-7": "aiManagerShift.gap.sg7",
} as const satisfies Record<ShiftSourceGap, MessageKey>;

export const SHIFT_REFUSAL_COPY = {
  misconduct_attribution_not_supported: "aiManagerShift.refusal.misconduct",
  write_action_not_supported: "aiManagerShift.refusal.write",
  open_shifts_not_available_for_role: "aiManagerShift.refusal.openShifts",
  forecast_not_supported: "aiManagerShift.refusal.forecast",
  unsupported_question: "aiManagerShift.refusal.unsupported",
} as const satisfies Record<ShiftRefusalCode, MessageKey>;

export const SHIFT_OPERATION_COPY = {
  consoleListShiftCloses: "aiManagerShift.source.closes",
  consoleGetShiftClose: "aiManagerShift.source.close",
  consoleGetOpenShiftsSummary: "aiManagerShift.source.openSummary",
  consoleListOpenShifts: "aiManagerShift.source.openList",
} as const satisfies Record<ShiftOperationId, MessageKey>;
