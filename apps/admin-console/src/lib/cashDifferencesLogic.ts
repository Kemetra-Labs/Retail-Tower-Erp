/**
 * RTV-144 pure rules of the cash differences view (VNext Insights › Cash differences). No React, no
 * fetch.
 *
 * The view renders the server's figures as returned: it never nets short against over, never sorts
 * or ranks, and never states a limit the server did not serve. The period rule is the cashier
 * exceptions one (92 days, `cashierExceptionsLogic`).
 *
 * The role gate mirrors the contract's roles (owner, tenant_admin, store_manager; any other role is
 * the server's non-disclosing 404). It is a navigation gate, not an authorization decision.
 */
import type { StoreCashDifferences } from "@/lib/cash-differences-queries";

const READ_ROLES = new Set(["owner", "tenant_admin", "store_manager"]);

/** Navigation gate: mirrors the contract's read roles. */
export const canReadCashDifferences = (role: string | null | undefined): boolean =>
  READ_ROLES.has(role ?? "");

/** Something is outside the figures: a count that was never made or a close not received. */
export const hasGaps = (s: StoreCashDifferences): boolean =>
  s.uncountedForcedCloses > 0 || s.openShifts > 0 || s.silentTills > 0;

/** There are counted closes and none of them has a difference. Says nothing about the gaps. */
export const noDifference = (s: StoreCashDifferences): boolean =>
  s.currencies.length > 0 && s.currencies.every((c) => c.closesWithDifference === 0);

/**
 * The classic shift list for one store and period, in the parameters it reads from its URL
 * (`shift-closes/shiftCloseFilters`: `store`, `from`, `to`, `min`, `currency`). With `store` set the
 * list reads the dates in that store's zone, as this report's business days are. It always lists
 * non-zero differences only; `limit` narrows to the closes short or over by that amount or more, in
 * that currency.
 */
export function shiftListLink(
  storeId: string,
  period: { from: string; to: string },
  limit?: { amount: string; currency: string },
): string {
  const search = new URLSearchParams({ store: storeId, from: period.from, to: period.to });
  if (limit) {
    search.set("min", limit.amount);
    search.set("currency", limit.currency);
  }
  return `/shift-closes?${search.toString()}`;
}
