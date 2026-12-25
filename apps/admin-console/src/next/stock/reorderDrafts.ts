import type { ReorderSuggestion } from "@/lib/reorder-suggestions-queries";
import { PANEL_DATA } from "../panel/usePanel";
import { OPEN_PANEL, countsPath } from "./countsLogic";
import { ORDER_NEW_PANEL, purchasingPath } from "./purchasingPaths";
import { type TransferProposal, proposalState } from "./transferProposal";

/**
 * RTV-86: what a Reorder row carries to "New order" and "Open a count session", as RTV-65 does for
 * transfers. It travels in the history state; the person reviews and saves, and only that writes.
 */

/** "New order" for the row's store. The proposal is the one a transfer takes (`proposalOf`). */
export function orderDraftLink(proposal: TransferProposal) {
  const search = new URLSearchParams({ store: proposal.storeId, panel: ORDER_NEW_PANEL });
  return { to: `${purchasingPath("orders")}?${search}`, state: proposalState(proposal) };
}

/** The reasons a new count can clear. The others wait for something else, or cannot be counted. */
const COUNTABLE: ReadonlySet<string> = new Set([
  "never_counted",
  "count_unclear",
  "stock_below_zero",
  "last_count_not_applied",
  "erp_movement_not_in_stock",
  "sale_held_back",
]);

export interface CountSeed {
  productId: string;
  name: string;
}

/** "Open a count session" for a row whose figure a count would fix, or null. */
export function countDraftLink(row: ReorderSuggestion) {
  if (row.storeStatus !== "active" || !COUNTABLE.has(row.trust.reason ?? "")) return null;
  return countSeedLink(row.storeId, row.productId, row.productName);
}

/** The "Open a count session" form of a store with one product filled in (also RTV-143). */
export function countSeedLink(storeId: string, productId: string, name: string) {
  const seed: CountSeed = { productId, name };
  return {
    to: `${countsPath(storeId)}?panel=${OPEN_PANEL}`,
    state: { [PANEL_DATA]: seed },
  };
}

/** The product in a history state, or null for anything else. */
export function countSeedFrom(state: unknown): CountSeed | null {
  if (typeof state !== "object" || state === null) return null;
  const held = (state as Record<string, unknown>)[PANEL_DATA];
  if (typeof held !== "object" || held === null) return null;
  const { productId, name } = held as Record<string, unknown>;
  return typeof productId === "string" && productId && typeof name === "string" && name
    ? { productId, name }
    : null;
}
