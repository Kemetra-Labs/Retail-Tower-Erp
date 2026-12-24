/**
 * RT-18 filters: parsed from and written to the URL, validated, and turned into
 * the list request. A close is listed when it needs a look: a non-zero variance or
 * void cash to check (RTV-101). The server applies it (`needs_review`), never the
 * page, so cursor pages and the empty state stay truthful.
 */
import type { MessageKey } from "@/i18n";
import type { ApprovalFilter, CloseKind, ShiftCloseListQuery } from "@/lib/shift-close-queries";
import { dayAfter, isCalendarDate, zonedDayStartIso } from "./shiftCloseDates";

export const PAGE_SIZE = 25;

export interface ShiftCloseFilters {
  storeId: string;
  fromDate: string;
  toDate: string;
  closeKind: CloseKind | "";
  minVariance: string;
  currency: string;
  approval: ApprovalFilter | "";
}

const CLOSE_KINDS: ReadonlySet<string> = new Set(["normal", "forced"]);
const APPROVALS: ReadonlySet<string> = new Set(["approved", "not_approved"]);

/**
 * The floor every link carried until RTV-101, meaning "any variance". Read as no
 * minimum: a saved link would otherwise keep hiding a close whose drawer agrees
 * only because of void cash to check.
 */
const RETIRED_FLOOR = /^0*\.0001$/;

function minimumFrom(search: URLSearchParams): string {
  const value = search.get("min") ?? "";
  return RETIRED_FLOOR.test(value) ? "" : value;
}

export function filtersFromSearch(search: URLSearchParams): ShiftCloseFilters {
  const kind = search.get("kind") ?? "";
  const approval = search.get("approval") ?? "";
  const date = (key: string) => {
    const value = search.get(key) ?? "";
    return isCalendarDate(value) ? value : "";
  };
  return {
    storeId: search.get("store") ?? "",
    fromDate: date("from"),
    toDate: date("to"),
    closeKind: CLOSE_KINDS.has(kind) ? (kind as CloseKind) : "",
    minVariance: minimumFrom(search),
    currency: search.get("currency") ?? "",
    approval: APPROVALS.has(approval) ? (approval as ApprovalFilter) : "",
  };
}

export function filtersToSearch(filters: ShiftCloseFilters): URLSearchParams {
  const pairs: [string, string][] = [
    ["store", filters.storeId],
    ["from", filters.fromDate],
    ["to", filters.toDate],
    ["kind", filters.closeKind],
    ["min", filters.minVariance],
    ["currency", filters.currency],
    ["approval", filters.approval],
  ];
  return new URLSearchParams(pairs.filter(([, value]) => value !== ""));
}

export type FilterErrors = Partial<
  Record<"minVariance" | "currency" | "range" | "date", MessageKey>
>;

const AMOUNT_PATTERN = /^\d{1,15}(\.\d{1,4})?$/;
const CURRENCY_PATTERN = /^[A-Za-z]{3}$/;
const ZERO_AMOUNT = /^0*(\.0*)?$/;

/** Pattern-checked fields: a non-blank value that does not match is an error. */
const PATTERN_RULES: {
  field: "minVariance" | "currency";
  pattern: RegExp;
  error: MessageKey;
}[] = [
  { field: "minVariance", pattern: AMOUNT_PATTERN, error: "shift.filter.minVarianceInvalid" },
  { field: "currency", pattern: CURRENCY_PATTERN, error: "shift.filter.currencyInvalid" },
];

/** A given date that is not a real calendar day. */
function hasBadDate(filters: ShiftCloseFilters): boolean {
  return [filters.fromDate, filters.toDate].some((date) => date !== "" && !isCalendarDate(date));
}

/** Both dates given and the end before the start (ISO dates compare as text). */
function isReversedRange(filters: ShiftCloseFilters): boolean {
  const bothGiven = filters.fromDate !== "" && filters.toDate !== "";
  return bothGiven && filters.toDate < filters.fromDate;
}

export function validateFilters(filters: ShiftCloseFilters): FilterErrors {
  const errors: FilterErrors = {};
  for (const rule of PATTERN_RULES) {
    const value = filters[rule.field];
    if (value !== "" && !rule.pattern.test(value)) errors[rule.field] = rule.error;
  }
  if (hasBadDate(filters)) errors.date = "shift.filter.dateInvalid";
  else if (isReversedRange(filters)) errors.range = "shift.filter.rangeInvalid";
  return errors;
}

/** What a list request is built from: the filters, and the zone dates are read in. */
export interface ListRequest {
  filters: ShiftCloseFilters;
  timeZone: string;
}

/**
 * The list query. `closed_from` is the start of the first day and `closed_to` the
 * (exclusive) start of the day after the last, both in `timeZone` (the selected
 * store's, else UTC). The cursor is added by the caller and is only valid with
 * the same filters.
 */
export function buildListQuery({ filters, timeZone }: ListRequest): ShiftCloseListQuery {
  return {
    ...reviewFilter(filters),
    page_size: PAGE_SIZE,
    ...attributeFilters(filters),
    ...dateBounds({ filters, timeZone }),
  };
}

/**
 * The minimum a person asked for, or undefined when the field is blank or zero
 * (the default is not a choice, so nothing states it as one).
 */
export function chosenMinVariance(filters: ShiftCloseFilters): string | undefined {
  const typed = filters.minVariance;
  return typed === "" || ZERO_AMOUNT.test(typed) ? undefined : typed;
}

/**
 * "Not approved" in the words of what is listed: without a chosen minimum the server
 * also keeps a close with void cash to check, whose approver approved only the variance.
 */
export function notApprovedKey(filters: ShiftCloseFilters): MessageKey {
  return chosenMinVariance(filters) === undefined
    ? "shift.filter.approvalNotApprovedOrVoid"
    : "shift.filter.approvalNotApproved";
}

/**
 * A minimum the person chose replaces `needs_review`: the two combine with AND, and
 * the minimum alone already says "variance of at least this".
 */
function reviewFilter(filters: ShiftCloseFilters): ShiftCloseListQuery {
  const minimum = chosenMinVariance(filters);
  return minimum === undefined ? { needs_review: true } : { min_abs_variance: minimum };
}

function attributeFilters(filters: ShiftCloseFilters): ShiftCloseListQuery {
  const query: ShiftCloseListQuery = {};
  if (filters.storeId) query.store_id = filters.storeId;
  if (filters.closeKind) query.close_kind = filters.closeKind;
  if (filters.currency) query.currency_code = filters.currency.toUpperCase();
  if (filters.approval) query.approval = filters.approval;
  return query;
}

function dateBounds({ filters, timeZone }: ListRequest): ShiftCloseListQuery {
  const query: ShiftCloseListQuery = {};
  if (filters.fromDate) query.closed_from = zonedDayStartIso({ date: filters.fromDate, timeZone });
  if (filters.toDate) {
    query.closed_to = zonedDayStartIso(dayAfter({ date: filters.toDate, timeZone }));
  }
  return query;
}
