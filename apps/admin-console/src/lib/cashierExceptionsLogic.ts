/**
 * RT-1838 pure rules of the cashier exceptions view (VNext Insights › Cashier exceptions). No React,
 * no fetch.
 *
 * The view renders the server's counts and rates as returned
 * (`console-cashier-exceptions.openapi.yaml`): it never computes a rate, never re-sorts, never ranks
 * or scores a person, and never turns a null rate into 0. What lives here only reads a row to choose
 * words: the range in the URL, which reason a rate is not shown, the rate as a percentage (a decimal
 * point shift of the served string, no arithmetic), and where a row's drill-down opens.
 *
 * The role gate mirrors the contract's roles (owner, tenant_admin, store_manager; any other role is
 * the server's non-disclosing 404). It is a navigation gate, not an authorization decision.
 */
import type { MessageKey } from "@/i18n";
import { UUID_PATTERN } from "@/lib/backend-envelope";
import type {
  CashierExceptionGap,
  CashierExceptionsQuery,
  ExceptionRate,
  OperatorExceptions,
} from "@/lib/cashier-exceptions-queries";
import { isCalendarDate } from "@/lib/shiftCloseDates";

const READ_ROLES = new Set(["owner", "tenant_admin", "store_manager"]);

/** Navigation gate: mirrors the contract's read roles. */
export const canReadCashierExceptions = (role: string | null | undefined): boolean =>
  READ_ROLES.has(role ?? "");

/** The six rates, in the contract's order; never re-ordered by a figure. */
export type RateId = keyof OperatorExceptions["rates"];
export const RATE_IDS: readonly RateId[] = [
  "voids",
  "returnsProcessed",
  "discountedSales",
  "managerApprovals",
  "forcedCloses",
  "closesWithVariance",
];

/** Each rate's column title and the base it is counted against (its denominator, in words). */
export const RATE_COPY: Readonly<Record<RateId, { title: MessageKey; base: MessageKey }>> = {
  voids: { title: "cashierExceptions.rate.voids", base: "cashierExceptions.base.sales" },
  returnsProcessed: {
    title: "cashierExceptions.rate.returns",
    base: "cashierExceptions.base.sales",
  },
  discountedSales: {
    title: "cashierExceptions.rate.discounts",
    base: "cashierExceptions.base.sales",
  },
  managerApprovals: {
    title: "cashierExceptions.rate.approvals",
    base: "cashierExceptions.base.sales",
  },
  forcedCloses: {
    title: "cashierExceptions.rate.forcedCloses",
    base: "cashierExceptions.base.shifts",
  },
  closesWithVariance: {
    title: "cashierExceptions.rate.variance",
    base: "cashierExceptions.base.closes",
  },
};

/** The gaps the contract names, in words; a code this console does not know still says something. */
const GAP_KEY: Readonly<Record<CashierExceptionGap, MessageKey>> = {
  unsynced_till_facts: "cashierExceptions.gap.unsynced",
  manual_discounts_provenance: "cashierExceptions.gap.discounts",
  manager_approvals_provenance: "cashierExceptions.gap.approvals",
};

export function gapKey(gap: string): MessageKey {
  return Object.hasOwn(GAP_KEY, gap)
    ? GAP_KEY[gap as CashierExceptionGap]
    : "cashierExceptions.gap.other";
}

// --- Range ----------------------------------------------------------------------

/** `to - from <= 91`: 92 business days inclusive (the contract's bound). */
const MAX_SPAN_DAYS = 91;
const DAY_MS = 86_400_000;

/** Calendar days from `from` to `to` (0 for one day), in UTC so no zone shifts it. */
const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

export type CashierRangeErrors = Partial<Record<"from" | "to", MessageKey>>;

/** The contract's 92-day range rule, at the field it belongs to (checked before anything is read). */
export function validateCashierRange(range: { from: string; to: string }): CashierRangeErrors {
  const errors: CashierRangeErrors = {};
  if (!isCalendarDate(range.from)) errors.from = "sales.filter.dateInvalid";
  if (!isCalendarDate(range.to)) errors.to = "sales.filter.dateInvalid";
  if (errors.from || errors.to) return errors;
  const span = daysBetween(range.from, range.to);
  if (span < 0) return { to: "sales.filter.rangeReversed" };
  return span > MAX_SPAN_DAYS ? { to: "cashierExceptions.range.tooWide" } : {};
}

/** The applied period from the URL (`from`, `to`), else the fallback. */
export function rangeFromSearch(
  search: URLSearchParams,
  fallback: { from: string; to: string },
): { from: string; to: string } {
  const from = search.get("from");
  const to = search.get("to");
  return from && to ? { from, to } : fallback;
}

/** The query sent: the active store when one is set (no picker for others), else the whole scope. */
export function buildCashierQuery(
  range: { from: string; to: string },
  storeId: string | null,
): CashierExceptionsQuery {
  return { from: range.from, to: range.to, ...(storeId ? { store_id: storeId } : {}) };
}

// --- Reading a row ----------------------------------------------------------------

const RATE = /^(\d+)\.(\d{2})(\d{2})$/;

/**
 * A served exact-decimal ratio as a percentage, for display only: the decimal point moves two
 * places, nothing is rounded ("0.0500" -> "5.00%", "1.2345" -> "123.45%"). A value outside the
 * contract's pattern is returned as served.
 */
export function ratePercent(rate: string): string {
  const m = RATE.exec(rate);
  if (!m) return rate;
  const whole = `${m[1]}${m[2]}`.replace(/^0+(?=\d)/, "");
  return `${whole}.${m[3]}%`;
}

/** Why a rate is shown, or why not, in words. Null rates are never 0. */
export type RateView =
  | { kind: "ok"; percent: string }
  /** Below the 30-sale floor: "too few sales". */
  | { kind: "too-few" }
  /** Above the floor but nothing to count against (no shift closed, no counted close). */
  | { kind: "no-base" };

export function rateView(
  rate: ExceptionRate,
  sampleState: OperatorExceptions["sampleState"],
): RateView {
  if (rate.state === "ok" && rate.rate !== null)
    return { kind: "ok", percent: ratePercent(rate.rate) };
  return sampleState === "insufficient_sample" || rate.denominator > 0
    ? { kind: "too-few" }
    : { kind: "no-base" };
}

/** The Receipts view of the sales list, filtered to one operator (console-sales 1.5.0-draft). */
const RECEIPTS_PATH = "/next/sales/receipts";

/**
 * A row's drill-down: that store's receipts, created by this operator, on the last day of the
 * period (Receipts lists one business day; the person changes the day there). Null when the ids
 * are not UUIDs (never a link the contract would refuse).
 */
export function receiptsLink(
  row: Pick<OperatorExceptions, "storeRef" | "operatorUserRef">,
  day: string,
): string | null {
  if (!UUID_PATTERN.test(row.storeRef) || !UUID_PATTERN.test(row.operatorUserRef)) return null;
  const search = new URLSearchParams({
    store: row.storeRef,
    date: day,
    operator: row.operatorUserRef,
  });
  return `${RECEIPTS_PATH}?${search.toString()}`;
}

/** The operator ids of the rows, once each, in row order (for the people-name lookup). */
export function operatorIdsOf(
  rows: readonly Pick<OperatorExceptions, "operatorUserRef">[],
): string[] {
  return [...new Set(rows.map((r) => r.operatorUserRef))];
}
