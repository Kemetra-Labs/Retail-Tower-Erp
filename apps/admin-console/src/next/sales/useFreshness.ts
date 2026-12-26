import { useScopedFreshness } from "../useScopedFreshness";

// RT-1761, RT-1762: the Vouchers and Payers views' reads are this page's reads too.
const SALES_KEYS = new Set([
  "sales",
  "sales-summary",
  "sales-by-store",
  "sales-by-product",
  "vouchers",
  "payer-accounts",
  "offers",
]);

export const isFetchingSales = (key: readonly unknown[]): boolean => SALES_KEYS.has(String(key[0]));

/** The Sales page's "Updated" time and whether any sales read is in flight (useScopedFreshness). */
export const useReadFreshness = (): { readAt: number | null; fetching: boolean } =>
  useScopedFreshness(isFetchingSales);
