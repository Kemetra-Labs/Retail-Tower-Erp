import type { Copy } from "../copy";
import type { ScopeInfo } from "../types";

/**
 * RT-1726 (RT-1725 C5): the one place that names a scope. The top-bar pill, the "Showing" line of
 * Today and the workspace pages, the switcher's first row, the scope-change announcement and the
 * Undo toast all read it, so they cannot disagree again (the RT-1719 All-Clear lesson).
 *
 * A store-limited member with no active store is not looking at "All stores": every read is
 * narrowed to their grant, so it is "My stores", with the grant size when the server gave it.
 * Never a guessed number: `count` is null unless the grant was read.
 */
export interface ScopeLabel {
  readonly name: string;
  /** Shown beside the name (the pill's «· N»); null when unknown or not applicable. */
  readonly count: number | null;
}

/** What "no active store" is called for this person. */
export function allScopeLabel(
  scope: ScopeInfo,
  c: Pick<Copy, "allStores" | "myStores">,
): ScopeLabel {
  return scope.limited
    ? { name: c.myStores, count: scope.accessCount }
    : { name: c.allStores, count: null };
}

/** The current scope: the active store, else "no active store" as above. */
export function scopeLabel(scope: ScopeInfo, c: Pick<Copy, "allStores" | "myStores">): ScopeLabel {
  if (scope.kind === "store") return { name: scope.storeName ?? scope.storeId ?? "", count: null };
  return allScopeLabel(scope, c);
}

/** The switcher's first row: "My stores — N stores" for a store-limited member, else "All stores". */
export function allScopeRow(
  scope: ScopeInfo,
  c: Pick<Copy, "allStores" | "myStores" | "storesCount">,
): string {
  if (!scope.limited) return c.allStores;
  return scope.accessCount === null
    ? c.myStores
    : `${c.myStores} — ${c.storesCount(scope.accessCount)}`;
}
