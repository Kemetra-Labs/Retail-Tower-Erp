/**
 * RT-1838 the one read behind Insights › Cashier exceptions: `consoleGetCashierExceptionSummary`
 * for the scope header's store, or for the whole scope, keyset paged on the shared paged-read
 * plumbing (typed errors, no self-retry, a failed Load more keeps the loaded rows). The key carries
 * the active tenant and store and the period, so a scope or period change starts a fresh list and
 * never stitches rows from two queries (the contract binds the cursor to `store_id`, `from` and
 * `to`). Read on view load, period apply, Load more and Refresh only: never on a timer. Reads only.
 */
import {
  type CashierEntry,
  type CashierEntryPage,
  consoleGetCashierExceptionSummary,
  toCashierPage,
} from "@/lib/cashier-exceptions-queries";
import { buildCashierQuery } from "@/lib/cashierExceptionsLogic";
import {
  type InventoryScope,
  type PagedState,
  useInventoryPages,
} from "@/stock-core/inventoryRead";

/** The first element of every cashier exceptions read key (Insights' Refresh and freshness match on it). */
const CASHIER_EXCEPTIONS_KEY = "cashier-exceptions";

/** `range` null (an invalid period) reads nothing: the key is disabled through a missing tenant. */
export function useCashierExceptions(
  scope: InventoryScope,
  range: { from: string; to: string } | null,
): PagedState<CashierEntry> {
  return useInventoryPages<CashierEntry, CashierEntryPage>({
    queryKey: [CASHIER_EXCEPTIONS_KEY, scope.tenantId, scope.activeStoreId, range],
    scope: range ? scope : { ...scope, tenantId: null },
    fetchPage: async ({ cursor }) =>
      toCashierPage(
        await consoleGetCashierExceptionSummary({
          ...buildCashierQuery(range ?? { from: "", to: "" }, scope.activeStoreId),
          ...(cursor ? { cursor } : {}),
        }),
      ),
  });
}
