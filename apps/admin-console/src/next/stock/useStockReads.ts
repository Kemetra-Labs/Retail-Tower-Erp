import { asLowStock, canReadLowStock } from "@/attention/lowStockLogic";
import { type OverviewSession, roleGate, storeQuery } from "@/attention/useOverviewPanels";
import {
  type ApiResult,
  OVERVIEW_KEY,
  type PanelState,
  overviewKey,
  readResult,
  usePanelQuery,
} from "@/attention/usePanelQuery";
import { getCountSessionsSetting } from "@/lib/count-session-queries";
import { type LowStockList, consoleListLowStock } from "@/lib/low-stock-queries";
import { NOT_SELLING_KEY } from "@/stock-core/useNotSelling";
import { REORDER_KEY } from "@/stock-core/useReorderSuggestions";
import { useScopedFreshness } from "../useScopedFreshness";
import { type CountsAudience, type CountsSetting, parseCountsSetting } from "./logic";

/** The top-N the Low stock view asks for: the contract's maximum, no paging. */
const LOW_STOCK_VIEW_LIMIT = 50;

export function useLowStockList(session: OverviewSession): PanelState<LowStockList> {
  return usePanelQuery({
    key: overviewKey("stock-low", session),
    gate: roleGate(canReadLowStock(session.role)),
    read: async () =>
      readResult(
        (await consoleListLowStock({
          limit: LOW_STOCK_VIEW_LIMIT,
          ...storeQuery(session),
        })) as ApiResult,
        asLowStock,
      ),
  });
}

export function useCountsSetting(
  session: OverviewSession,
  audience: CountsAudience,
): PanelState<CountsSetting> {
  return usePanelQuery({
    key: [...overviewKey("stock-counts", session), audience],
    gate: roleGate(audience !== "none"),
    read: async () =>
      readResult((await getCountSessionsSetting()) as ApiResult, (d) =>
        parseCountsSetting(d, audience),
      ),
  });
}

/** RT-1806 the On hand view's reads (inventoryQueryKeys): ledger, locations, on-hand, tracking. */
const ON_HAND_READS: ReadonlySet<string> = new Set([
  "movements",
  "locations",
  "on-hand",
  "tracking",
]);

/** The reads this page owns: its own panel reads, the Differences reads and the count reads. */
export const isFetchingStock = (key: readonly unknown[]): boolean =>
  key[0] === "stock-discrepancies" ||
  key[0] === "counts" ||
  key[0] === "transfers" ||
  // RTV-30 write-off requests.
  key[0] === "write-offs" ||
  // RT-1841 Reorder.
  key[0] === REORDER_KEY ||
  // RTV-143 Not selling, and the expired and near-expiry batches on the same view.
  key[0] === NOT_SELLING_KEY ||
  (key[0] === "tracking" && key[3] === "findings") ||
  // RT-1806 the On hand view (S-B1 ledger and locations, S-B2 on-hand and tracking).
  (key[0] === "inventory" && typeof key[3] === "string" && ON_HAND_READS.has(key[3])) ||
  (key[0] === OVERVIEW_KEY[0] && typeof key[1] === "string" && key[1].startsWith("stock-"));

/**
 * What Refresh also asks again, without counting for the "Updated" time: the tenant's tracking
 * summary, which the frame reads once and keeps (its age says nothing about the stock on screen),
 * and a product name that could not be read (the names it has are left alone).
 */
export const isRefreshedAside = (key: readonly unknown[], status: string): boolean =>
  (key[0] === "tracking" && key[2] === "summary") ||
  (key[0] === "count-products" && status === "error");

/** The Stock page's "Updated" time and whether any of its reads is in flight (useScopedFreshness). */
export const useStockFreshness = (): { readAt: number | null; fetching: boolean } =>
  useScopedFreshness(isFetchingStock);
