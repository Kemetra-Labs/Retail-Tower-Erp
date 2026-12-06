import { useScopedFreshness } from "../useScopedFreshness";

const SALES_KEYS = new Set(["sales", "sales-summary", "sales-by-store"]);

export const isFetchingSales = (key: readonly unknown[]): boolean => SALES_KEYS.has(String(key[0]));

/** The Sales page's "Updated" time and whether any sales read is in flight (useScopedFreshness). */
export const useReadFreshness = (): { readAt: number | null; fetching: boolean } =>
  useScopedFreshness(isFetchingSales);
