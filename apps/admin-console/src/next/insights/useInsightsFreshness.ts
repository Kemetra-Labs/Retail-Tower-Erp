import { useScopedFreshness } from "../useScopedFreshness";

// RT-1781: the reads of the Insights reports (the sales summary, the by-store read with I2, and the
// lost-demand summary with RT-1835, the cashier exception summary with RT-1838, the cash
// differences with RTV-144, the day-close reads with RTV-156).
const INSIGHTS_KEYS = new Set([
  "sales-summary",
  "sales-by-store",
  "lost-demand",
  "cashier-exceptions",
  "cash-differences",
  "day-close",
]);

export const isFetchingInsights = (key: readonly unknown[]): boolean =>
  INSIGHTS_KEYS.has(String(key[0]));

/** The Insights page's "Updated" time and whether any of its reads is in flight. */
export const useInsightsFreshness = (): { readAt: number | null; fetching: boolean } =>
  useScopedFreshness(isFetchingInsights);
