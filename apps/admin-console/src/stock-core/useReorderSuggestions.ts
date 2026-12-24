/**
 * RT-1841 the one read behind Stock › Reorder: `consoleListReorderSuggestions` for the scope
 * header's store, or for the whole scope, keyset paged on the shared Stock plumbing (typed errors,
 * no self-retry, a failed Load more keeps the loaded rows). The key carries the active tenant and
 * store and the target, so a scope or target change starts a fresh list and never stitches rows
 * from two queries (the contract binds the cursor to `store_id` and `target_cover_days`). Read on
 * view load, Load more and Refresh only: never on a timer. Reads only.
 */
import {
  type ReorderEntry,
  type ReorderEntryPage,
  consoleListReorderSuggestions,
  toEntryPage,
} from "@/lib/reorder-suggestions-queries";
import { type ReorderAssumptions, buildReorderQuery } from "@/lib/reorderSuggestionsLogic";
import { type InventoryScope, type PagedState, useInventoryPages } from "./inventoryRead";

/** The first element of every reorder read key (Stock's Refresh and freshness match on it). */
export const REORDER_KEY = "reorder-suggestions";

export function useReorderSuggestions(
  scope: InventoryScope,
  coverDays: number,
  assumed: ReorderAssumptions,
): PagedState<ReorderEntry> {
  return useInventoryPages<ReorderEntry, ReorderEntryPage>({
    queryKey: [
      REORDER_KEY,
      scope.tenantId,
      scope.activeStoreId,
      coverDays,
      assumed.lead,
      assumed.change,
    ],
    scope,
    fetchPage: async ({ cursor }) =>
      toEntryPage(
        await consoleListReorderSuggestions({
          ...buildReorderQuery(coverDays, scope.activeStoreId, assumed),
          ...(cursor ? { cursor } : {}),
        }),
      ),
  });
}
