import type { CatalogProduct } from "@/lib/catalog-queries";

/**
 * RT-1753 (W1) pure helpers of the VNext count pages: their paths, their panels and the products
 * chosen for a new session. No React, no fetch. The rules (who may count, which state allows what)
 * stay in `stock-core/countLogic` and on the server.
 */

/** The Counts view, a store's sessions, or one session. */
export function countsPath(storeId?: string, sessionId?: string): string {
  if (!storeId) return "/next/stock/counts";
  const store = `/next/stock/counts/${storeId}`;
  return sessionId ? `${store}/${sessionId}` : store;
}

/** The same session on the current console (review, approval and late findings stay there). */
export function classicSessionPath(storeId: string, sessionId: string): string {
  return `/inventory/stores/${storeId}/counts/${sessionId}`;
}

/** `?panel=` values: open a session (a store's page), cancel one (a session's page). */
export const OPEN_PANEL = "count-new";
export const CANCEL_PANEL = "count-cancel";
export const RECOUNT_PANEL = "count-recount";

/** The products chosen for a new session, in the order they were chosen. */
/** RTV-86: a product carried from a Reorder row has only its id and name. */
export type ChosenProduct = Pick<CatalogProduct, "productId" | "name">;

export type Chosen = readonly ChosenProduct[];

export function toggleChosen(chosen: Chosen, product: ChosenProduct): Chosen {
  return chosen.some((p) => p.productId === product.productId)
    ? chosen.filter((p) => p.productId !== product.productId)
    : [...chosen, product];
}

export const NOTE_MAX = 500;

/** The create body: the chosen products and the note when one was written (trimmed). */
export function openBody(chosen: Chosen, note: string) {
  const trimmed = note.trim();
  return {
    scope: { kind: "products" as const, productIds: chosen.map((p) => p.productId) },
    ...(trimmed ? { note: trimmed } : {}),
  };
}
