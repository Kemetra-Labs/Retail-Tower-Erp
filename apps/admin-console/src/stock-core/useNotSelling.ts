/**
 * RTV-143 the one read behind Stock › Not selling: `consoleListNotSellingStock` for the scope
 * header's store, or for the whole scope, keyset paged on the shared Stock plumbing (typed errors,
 * no self-retry, a failed Load more keeps the loaded rows). The key carries the active tenant and
 * store, so a scope change starts a fresh list (the contract binds the cursor to `store_id`). Read
 * on view load, Load more and Refresh only: never on a timer.
 */
import {
  type NotSellingList,
  type NotSellingPage,
  consoleListNotSellingStock,
  toListPage,
} from "@/lib/not-selling-queries";
import { type InventoryScope, type PagedState, useInventoryPages } from "./inventoryRead";

/** The first element of the read key (Stock's Refresh and freshness match on it). */
export const NOT_SELLING_KEY = "not-selling";

/** The pages read so far; `rows` are pages, and each page carries its own rows. */
export function useNotSelling(scope: InventoryScope): PagedState<NotSellingList> {
  return useInventoryPages<NotSellingList, NotSellingPage>({
    queryKey: [NOT_SELLING_KEY, scope.tenantId, scope.activeStoreId],
    scope,
    fetchPage: async ({ cursor }) =>
      toListPage(
        await consoleListNotSellingStock({
          ...(scope.activeStoreId ? { store_id: scope.activeStoreId } : {}),
          ...(cursor ? { cursor } : {}),
        }),
      ),
  });
}
