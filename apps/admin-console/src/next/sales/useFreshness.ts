import { useScopedFreshness } from "../useScopedFreshness";

// RT-1761..1763: the Vouchers, Payers and Offers views are this page's reads too.
const SALES_KEYS = new Set(["sales", "sales-summary", "sales-by-store", "vouchers"]);

export const isFetchingSales = (key: readonly unknown[]): boolean => SALES_KEYS.has(String(key[0]));

/** The Sales page's "Updated" time and whether any sales read is in flight (useScopedFreshness). */
export const useReadFreshness = (): { readAt: number | null; fetching: boolean } =>
  useScopedFreshness(isFetchingSales);
