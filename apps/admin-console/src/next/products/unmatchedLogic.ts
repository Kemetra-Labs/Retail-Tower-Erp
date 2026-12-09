import { isProductId } from "@/catalog-core/catalogDetailLogic";
import type {
  BulkDismissOutcome,
  ListUnknownItemsParams,
  ReviewQueueItem,
} from "@/lib/unknown-items-queries";
import { PRODUCTS_BASE } from "./logic";

/**
 * RT-1742 (S4) pure rules of the Unmatched barcodes view (RT-1734 D1 and D8). No React, no fetch.
 *
 *   - The view re-presents the existing unknown-items queue: the same list params the classic
 *     screen sends, the active store as `store_id` (RLS stays the authority), cursor pages and no
 *     invented totals.
 *   - Filters live in the URL, so a link or Back restores them; an unknown value reads as the default.
 *   - Product create from a barcode stays on the current console (S4-D1 option A, owner 2026-12-08):
 *     only owner and tenant admin are offered that link, as the command allows only them.
 */

const UNMATCHED_VIEW = "unmatched";
export const UNMATCHED_PATH = `${PRODUCTS_BASE}/${UNMATCHED_VIEW}`;
/** The inspected item, deep-linkable. */
export const ITEM_PARAM = "item";

export const UNMATCHED_STATUSES = ["pending", "dismissed", "resolved"] as const;
export type UnmatchedStatus = (typeof UNMATCHED_STATUSES)[number];
export const UNMATCHED_SORTS = ["age_desc", "age_asc", "store"] as const;
export type UnmatchedSort = (typeof UNMATCHED_SORTS)[number];
const UNMATCHED_GROUPS = ["store", "source_system"] as const;
type UnmatchedGroup = (typeof UNMATCHED_GROUPS)[number];

export interface UnmatchedFilters {
  status: UnmatchedStatus;
  /** The source system as typed; empty is every source. */
  source: string;
  sort: UnmatchedSort;
  group: UnmatchedGroup | "";
}

const DEFAULT_UNMATCHED: UnmatchedFilters = {
  status: "pending",
  source: "",
  sort: "age_desc",
  group: "",
};

function pick<T extends string>(all: readonly T[], value: string | null, fallback: T): T {
  return (all as readonly string[]).includes(value ?? "") ? (value as T) : fallback;
}

export function unmatchedFromSearch(params: URLSearchParams): UnmatchedFilters {
  return {
    status: pick(UNMATCHED_STATUSES, params.get("status"), DEFAULT_UNMATCHED.status),
    source: params.get("source") ?? "",
    sort: pick(UNMATCHED_SORTS, params.get("sort"), DEFAULT_UNMATCHED.sort),
    group: params.get("group") ? pick(UNMATCHED_GROUPS, params.get("group"), "store") : "",
  };
}

/** Only the values that differ from the defaults go in the URL. */
export function unmatchedToSearch(f: UnmatchedFilters, item?: string | null): URLSearchParams {
  const out = new URLSearchParams();
  if (f.status !== DEFAULT_UNMATCHED.status) out.set("status", f.status);
  if (f.source !== "") out.set("source", f.source);
  if (f.sort !== DEFAULT_UNMATCHED.sort) out.set("sort", f.sort);
  if (f.group !== "") out.set("group", f.group);
  if (item) out.set(ITEM_PARAM, item);
  return out;
}

export const isDefaultUnmatched = (f: UnmatchedFilters): boolean =>
  f.status === DEFAULT_UNMATCHED.status &&
  f.source === "" &&
  f.sort === DEFAULT_UNMATCHED.sort &&
  f.group === "";

/** The list params, as the classic queue builds them (no cursor: the walk adds it). */
export function unmatchedParams(
  f: UnmatchedFilters,
  activeStoreId: string | null,
): ListUnknownItemsParams {
  const source = f.source.trim();
  return {
    status: f.status,
    sort: f.sort,
    ...(activeStoreId ? { store_id: activeStoreId } : {}),
    ...(source ? { source_system: source } : {}),
    ...(f.group ? { group_by: f.group } : {}),
  };
}

/** An item id the API would refuse (not a UUID) reads as "not available", with no request. */
export const readableItemId = (id: string | null): string | null =>
  isProductId(id ?? undefined) ? id : null;

/** Create from a barcode is owner and tenant admin only (others get a non-disclosing 404). */
export const canCreateFromUnmatched = (role: string | null | undefined): boolean =>
  role === "owner" || role === "tenant_admin";

/** The value rows are grouped by, when a grouping is chosen; the server orders them contiguously. */
export function groupValue(item: ReviewQueueItem, group: UnmatchedFilters["group"]): string | null {
  if (group === "store") return item.store_id;
  if (group === "source_system") return item.source_system ?? "";
  return null;
}

export type Age = { unit: "now" } | { unit: "min" | "h" | "d"; n: number };

/** How long ago an item was first seen; a time in the future (clock skew) reads as now. */
export function ageOf(encounteredAt: string, nowMs: number): Age | null {
  const at = Date.parse(encounteredAt);
  if (Number.isNaN(at)) return null;
  const minutes = Math.floor((nowMs - at) / 60_000);
  if (minutes < 1) return { unit: "now" };
  if (minutes < 60) return { unit: "min", n: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { unit: "h", n: hours };
  return { unit: "d", n: Math.floor(hours / 24) };
}

export interface BulkSummary {
  dismissed: number;
  alreadyHandled: number;
  notFound: number;
  /** Ids sent that the server gave no known outcome for: said so, never counted as dismissed. */
  noAnswer: number;
}

/** One count per outcome the server returned, and the sent ids it did not answer. */
export function summarizeBulk(
  outcomes: readonly BulkDismissOutcome[],
  sent: readonly string[],
): BulkSummary {
  const out: BulkSummary = { dismissed: 0, alreadyHandled: 0, notFound: 0, noAnswer: 0 };
  const answered = new Set<string>();
  for (const o of outcomes) {
    if (!sent.includes(o.id) || answered.has(o.id)) continue;
    if (o.outcome === "dismissed") out.dismissed += 1;
    else if (o.outcome === "already_reconciled") out.alreadyHandled += 1;
    else if (o.outcome === "not_found") out.notFound += 1;
    else continue;
    answered.add(o.id);
  }
  out.noAnswer = sent.filter((id) => !answered.has(id)).length;
  return out;
}
