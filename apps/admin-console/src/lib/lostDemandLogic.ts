/**
 * RT-1835 pure rules of the lost-demand report (VNext Insights › Lost demand). No React, no fetch.
 * The report renders the server's counts as returned: it never sums rows, never turns a missing value
 * into 0, and never names a product it has not resolved from the catalog.
 *
 * The role gate mirrors the contract's roles (owner, tenant_admin, store_manager; any other role is
 * the server's non-disclosing 404). It is a navigation gate, not an authorization decision.
 */
import type { MessageKey } from "@/i18n";
import {
  type LostDemandGroupBy,
  type LostDemandKey,
  type LostDemandQuery,
  type LostDemandReason,
  type LostDemandRow,
  lostDemandRangeProblem,
} from "@/lib/lost-demand-queries";
import { isCalendarDate } from "@/lib/shiftCloseDates";

const READ_ROLES = new Set(["owner", "tenant_admin", "store_manager"]);

/** Navigation gate: mirrors the contract's read roles. */
export const canReadLostDemand = (role: string | null | undefined): boolean =>
  READ_ROLES.has(role ?? "");

export const GROUP_BYS: readonly LostDemandGroupBy[] = ["item", "reason", "store", "day"];
export const REASONS: readonly LostDemandReason[] = ["out_of_stock", "not_carried"];

export const GROUP_BY_KEY: Readonly<Record<LostDemandGroupBy, MessageKey>> = {
  item: "lostDemand.groupBy.item",
  reason: "lostDemand.groupBy.reason",
  store: "lostDemand.groupBy.store",
  day: "lostDemand.groupBy.day",
};

export const REASON_KEY: Readonly<Record<LostDemandReason, MessageKey>> = {
  out_of_stock: "lostDemand.reason.outOfStock",
  not_carried: "lostDemand.reason.notCarried",
};

export interface LostDemandParams {
  from: string;
  to: string;
  groupBy: LostDemandGroupBy;
  /** Undefined: both reasons. */
  reason?: LostDemandReason;
}

const isGroupBy = (v: string | null): v is LostDemandGroupBy =>
  (GROUP_BYS as readonly string[]).includes(v ?? "");
const isReason = (v: string | null): v is LostDemandReason =>
  (REASONS as readonly string[]).includes(v ?? "");

/** The applied report from the URL: an unknown `group_by` is the default (item), an unknown reason is none. */
export function paramsFromSearch(
  search: URLSearchParams,
  fallback: { from: string; to: string },
): LostDemandParams {
  const from = search.get("from");
  const to = search.get("to");
  const groupBy = search.get("group_by");
  const reason = search.get("reason");
  return {
    ...(from && to ? { from, to } : fallback),
    groupBy: isGroupBy(groupBy) ? groupBy : "item",
    reason: isReason(reason) ? reason : undefined,
  };
}

/** The URL of a report; the default grouping and "both reasons" stay out of it. */
export function paramsToSearch(p: LostDemandParams): URLSearchParams {
  const out = new URLSearchParams({ from: p.from, to: p.to });
  if (p.groupBy !== "item") out.set("group_by", p.groupBy);
  if (p.reason) out.set("reason", p.reason);
  return out;
}

export type LostDemandRangeErrors = Partial<Record<"from" | "to", MessageKey>>;

/** The message of each range problem, at the To field (client check and server 400 alike). */
export const LOST_DEMAND_RANGE_KEY = {
  "to-before-from": "sales.filter.rangeReversed",
  "range-too-wide": "lostDemand.range.tooWide",
} as const satisfies Record<string, MessageKey>;

/** The contract's 92-day range rule, at the field it belongs to. */
export function validateLostDemandRange(range: {
  from: string;
  to: string;
}): LostDemandRangeErrors {
  const errors: LostDemandRangeErrors = {};
  if (!isCalendarDate(range.from)) errors.from = "sales.filter.dateInvalid";
  if (!isCalendarDate(range.to)) errors.to = "sales.filter.dateInvalid";
  if (errors.from || errors.to) return errors;
  const problem = lostDemandRangeProblem(range);
  return problem ? { to: LOST_DEMAND_RANGE_KEY[problem] } : {};
}

/** The query sent: the active store when one is set (no picker for others), else the whole scope. */
export function buildLostDemandQuery(p: LostDemandParams, storeId: string | null): LostDemandQuery {
  return {
    from: p.from,
    to: p.to,
    group_by: p.groupBy,
    ...(p.reason ? { reason: p.reason } : {}),
    ...(storeId ? { store_id: storeId } : {}),
  };
}

/** What a row is about, read from its one-field key. */
export type LostDemandSubject =
  | { kind: "product"; id: string }
  | { kind: "barcode"; code: string }
  | { kind: "text"; text: string }
  | { kind: "reason"; reason: LostDemandReason }
  | { kind: "store"; id: string }
  | { kind: "day"; day: string }
  | { kind: "unknown" };

export function subjectOf(key: LostDemandKey): LostDemandSubject {
  if (key.productId) return { kind: "product", id: key.productId };
  if (key.barcode !== undefined) return { kind: "barcode", code: key.barcode };
  if (key.descriptionNormalized !== undefined) {
    return { kind: "text", text: key.descriptionNormalized };
  }
  if (key.reason) return { kind: "reason", reason: key.reason };
  if (key.storeId) return { kind: "store", id: key.storeId };
  if (key.day) return { kind: "day", day: key.day };
  return { kind: "unknown" };
}

/** The product ids of the rows, once each, in row order (for the catalog name lookup). */
export function productIdsOf(rows: readonly LostDemandRow[]): string[] {
  const ids = rows.flatMap((r) => (r.key.productId ? [r.key.productId] : []));
  return [...new Set(ids)];
}

/**
 * Rows that point at an empty shelf, where the reorder view (Stock › Low stock) is the next place to
 * look: the reason-grouped `out_of_stock` row, and a catalog product's row while the report is
 * filtered to `out_of_stock`. A barcode or typed text names no stocked product, so it gets no link.
 */
export function isOutOfStockRow(row: LostDemandRow, filter: LostDemandReason | undefined): boolean {
  if (row.key.reason) return row.key.reason === "out_of_stock";
  return filter === "out_of_stock" && Boolean(row.key.productId);
}
