/**
 * RTV-54 the one read behind "why this number": `consoleGetReorderExplanation` for one product at
 * one store. Requested only while its panel is open, never retried on its own and never on a timer.
 * The key starts with the reorder read's, so Stock's Refresh covers it. Reads only.
 */
import {
  type ReorderExplanation,
  consoleGetReorderExplanation,
} from "@/lib/reorder-suggestions-queries";
import { type ProductTarget, type ReadState, useInventoryRead } from "./inventoryRead";
import { REORDER_KEY } from "./useReorderSuggestions";

export function useReorderExplanation(target: ProductTarget): ReadState<ReorderExplanation> {
  const { scope, storeId, productId } = target;
  return useInventoryRead({
    queryKey: [REORDER_KEY, "explanation", scope.tenantId, storeId, productId],
    scope,
    load: () => consoleGetReorderExplanation(storeId, productId),
  });
}
