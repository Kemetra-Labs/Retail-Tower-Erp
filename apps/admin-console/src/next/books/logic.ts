import { canManageMappings } from "@/lib/erpMappingLogic";
import { canReadErpStatus, isStoreFilter } from "@/lib/erpStatusLogic";
import { canUseProductReconciliation } from "@/lib/productReconLogic";
import { isQuarantineStateFilter } from "@/sales-core/quarantineLogic";
import { canUseSaleSyncOps, isUuid } from "@/sales-core/saleSyncLogic";

/**
 * RT-1785 (Books B1) pure rules of the Books workspace (RT-1746 plan, sections 2 and 3). The server
 * stays the authority for roles and store scope; these gates mirror the classic screens' own gates
 * (`canReadErpStatus`, `canUseSaleSyncOps`), so VNext offers a view exactly where classic does.
 */

export const BOOKS_VIEWS = ["sync", "repair", "refused", "links", "setup", "reconcile"] as const;
export type BooksView = (typeof BOOKS_VIEWS)[number];

/** The tab in the URL; a missing or unknown one opens Sync (the default view). */
export function booksViewOf(urlView: string | undefined): BooksView {
  return (BOOKS_VIEWS as readonly string[]).includes(urlView ?? "")
    ? (urlView as BooksView)
    : "sync";
}

/**
 * Which Books views a role may read, each by its classic screen's gate. Item setup (RTV-147) is about
 * the whole company: the server answers 404 to a member limited to some stores.
 */
export function booksAccess(
  role: string | null | undefined,
  limited = false,
): Readonly<Record<BooksView, boolean>> {
  return {
    sync: canReadErpStatus(role),
    repair: canUseSaleSyncOps(role),
    refused: canUseSaleSyncOps(role),
    links: canManageMappings(role),
    setup: canManageMappings(role) && !limited,
    reconcile: canUseProductReconciliation(role),
  };
}

/**
 * The store a Books list reads: the shell's active store when one is chosen, else the `?store=` in
 * the URL ("" = all stores of the caller). `valid` is false for a malformed value, which is never
 * sent (it reads "not available", like the API's non-disclosing 404 for an out-of-scope store).
 */
export function storeFilterOf(
  activeStoreId: string | null,
  fromUrl: string | null,
): { storeId: string; valid: boolean; fixed: boolean } {
  if (activeStoreId) return { storeId: activeStoreId, valid: true, fixed: true };
  const storeId = fromUrl ?? "";
  return { storeId, valid: isStoreFilter(storeId), fixed: false };
}

/** The refused-sales `?state=` filter: "" (the open queue) or one of the contract's four states. */
export function stateFilterOf(fromUrl: string | null): { state: string; valid: boolean } {
  const state = fromUrl ?? "";
  return { state, valid: isQuarantineStateFilter(state) };
}

/** Views whose reads are tenant-wide (RT-1746 plan 2.2, 2.3): the store filter does not apply. */
export const TENANT_VIEWS: ReadonlySet<BooksView> = new Set(["links", "setup", "reconcile"]);

/** A record id from the URL (`?sel=`, the record page) is sent only when it is well formed. */
export function isRecordRef(value: string | null | undefined): value is string {
  return typeof value === "string" && isUuid(value);
}

/** Query keys of every Books read, for the page's freshness and Refresh. */
const BOOKS_KEYS = new Set([
  "erp-status",
  "sale-sync",
  "sale-quarantine",
  "erp-mappings",
  "product-recon",
]);

export const isBooksRead = (key: readonly unknown[]): boolean => BOOKS_KEYS.has(String(key[0]));

/** The same record reference, whatever the case of its hex digits (a UUID). */
export const sameRef = (a: string | null, b: string): boolean =>
  a !== null && a.toLowerCase() === b.toLowerCase();

/**
 * A record read for an inspector that belongs to another store than the list's store filter (the
 * shell's store changed while `?sel=` stayed open): it is not shown (the Sales record panel's rule).
 */
export const outsideStore = (filterStoreId: string, recordStoreId: string): boolean =>
  filterStoreId !== "" && filterStoreId.toLowerCase() !== recordStoreId.toLowerCase();

/**
 * The page's read predicate for one shown filter (`shown`: view, store and state). A new predicate per
 * filter makes the page read its "Updated" time again when the filter changes, also when the list is
 * served from a fresh cache and no request starts (useScopedFreshness).
 */
export function booksReadsFor(shown: string): (key: readonly unknown[]) => boolean {
  return (key) => shown !== "" && isBooksRead(key);
}

/**
 * Whether an inspector shows its record: the reference is well formed and, under a store filter, the
 * record's own read confirmed it is of that store. `hidden` is a record read and found outside it.
 */
export function inspectorView(
  valid: boolean,
  filterStoreId: string,
  recordStoreId: string | undefined,
): { shown: boolean; hidden: boolean } {
  const read = recordStoreId !== undefined;
  const outside = read && outsideStore(filterStoreId, recordStoreId);
  const confirmed = filterStoreId === "" || (read && !outside);
  return { shown: valid && confirmed, hidden: !valid || outside };
}
