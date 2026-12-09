import type { ListUnknownItemsParams } from "@/lib/unknown-items-queries";
import { PRODUCTS_BASE } from "./logic";

/**
 * RT-1742 (S4) pure rules of the Unmatched barcodes view (RT-1734 D1, D8). No React, no fetch.
 *
 *   - The filters live in the URL, so a view can be shared and Back restores it; a value outside the
 *     contract's enums reads as the default, never as a request the server would refuse.
 *   - The source system filter is sent exactly as typed (trimmed only of nothing: verbatim).
 *   - The active store is sent as `store_id`, as the classic queue does; RLS stays the authority.
 *   - Read roles mirror the API's list role gate; the server stays the authority.
 */
export const UNMATCHED_PATH = `${PRODUCTS_BASE}/unmatched`;

export type UnmatchedStatus = NonNullable<ListUnknownItemsParams["status"]>;
export type UnmatchedSort = NonNullable<ListUnknownItemsParams["sort"]>;
export type UnmatchedGroup = NonNullable<ListUnknownItemsParams["group_by"]> | "";

export const STATUSES: readonly UnmatchedStatus[] = ["pending", "dismissed", "resolved"];
export const SORTS: readonly UnmatchedSort[] = ["age_desc", "age_asc", "store"];
export const GROUPS: readonly UnmatchedGroup[] = ["", "store", "source_system"];

export interface UnmatchedFilters {
  status: UnmatchedStatus;
  source: string;
  sort: UnmatchedSort;
  group: UnmatchedGroup;
}

export const DEFAULT_UNMATCHED: UnmatchedFilters = {
  status: "pending",
  source: "",
  sort: "age_desc",
  group: "",
};

function oneOf<T extends string>(all: readonly T[], value: string | null, fallback: T): T {
  return value !== null && (all as readonly string[]).includes(value) ? (value as T) : fallback;
}

export function unmatchedFromSearch(params: URLSearchParams): UnmatchedFilters {
  return {
    status: oneOf(STATUSES, params.get("status"), DEFAULT_UNMATCHED.status),
    source: params.get("source") ?? "",
    sort: oneOf(SORTS, params.get("sort"), DEFAULT_UNMATCHED.sort),
    group: oneOf(GROUPS, params.get("group"), DEFAULT_UNMATCHED.group),
  };
}

/** The URL of a filter set: defaults are left out, so the plain view is the plain path. */
export function unmatchedToSearch(f: UnmatchedFilters): URLSearchParams {
  const p = new URLSearchParams();
  if (f.status !== DEFAULT_UNMATCHED.status) p.set("status", f.status);
  if (f.source !== "") p.set("source", f.source);
  if (f.sort !== DEFAULT_UNMATCHED.sort) p.set("sort", f.sort);
  if (f.group !== "") p.set("group", f.group);
  return p;
}

export function isDefaultUnmatched(f: UnmatchedFilters): boolean {
  return unmatchedToSearch(f).toString() === "";
}

/** The list request: no cursor and no limit here (the walk adds them). */
export function unmatchedParams(
  f: UnmatchedFilters,
  storeId: string | null,
): ListUnknownItemsParams {
  return {
    status: f.status,
    sort: f.sort,
    ...(storeId ? { store_id: storeId } : {}),
    ...(f.source !== "" ? { source_system: f.source } : {}),
    ...(f.group !== "" ? { group_by: f.group } : {}),
  };
}

/**
 * Create from an unmatched barcode is owner and organization admin only (the command's role gate)
 * and stays on the current console (owner decision S4-D1 option A, 2026-12-08). It is the one
 * action offered by role; every other action is offered by the entry's state (VG-5).
 */
export const canCreateFromUnmatched = (role: string | null | undefined): boolean =>
  role === "owner" || role === "tenant_admin";

/** The classic queue, where create from an unmatched barcode stays (S4-D1 option A). */
export const CLASSIC_UNMATCHED = "/unknown-items";

/** FR-044: a bulk dismiss over this many ids is rejected whole; the view never clamps. */
export { BULK_DISMISS_MAX } from "@/lib/unknown-items-queries";
export { type BulkCounts, bulkCounts } from "@/catalog-core/unknownItemOutcomes";

/** The group a row belongs to under the current grouping, or null when not grouped. */
export function groupOf(
  row: { store_id: string; source_system?: string | null },
  group: UnmatchedGroup,
): string | null {
  if (group === "store") return row.store_id.toLowerCase();
  if (group === "source_system") return row.source_system ?? "";
  return null;
}
