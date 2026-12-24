/**
 * RTV-144 the one read behind Insights › Cash differences: `consoleGetCashDifferences`, for the
 * scope header's store or the whole scope, on the shared single-read plumbing (typed errors, no
 * self-retry). The key carries the active tenant and store and the period. Read on view load, period
 * apply and Refresh only: never on a timer. Reads only.
 */
import { type CashDifferences, consoleGetCashDifferences } from "@/lib/cash-differences-queries";
import { type InventoryScope, type ReadState, useInventoryRead } from "@/stock-core/inventoryRead";

/** `range` null (an invalid period) reads nothing: the key is disabled through a missing tenant. */
export function useCashDifferences(
  scope: InventoryScope,
  range: { from: string; to: string } | null,
): ReadState<CashDifferences> {
  return useInventoryRead({
    queryKey: ["cash-differences", scope.tenantId, scope.activeStoreId, range],
    scope: range ? scope : { ...scope, tenantId: null },
    load: () =>
      consoleGetCashDifferences({
        ...(range ?? { from: "", to: "" }),
        ...(scope.activeStoreId ? { store_id: scope.activeStoreId } : {}),
      }),
  });
}
