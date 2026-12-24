import type { ReorderSuggestion } from "@/lib/reorder-suggestions-queries";
import { POSITIVE_QUANTITY } from "@/lib/statusMoveLogic";
import { PANEL_DATA } from "../panel/usePanel";
import { TRANSFER_NEW_PANEL, transfersPath } from "./transfersLogic";

/**
 * RTV-65: a Reorder suggestion carried to "New transfer" as something to review. It holds what the
 * server served for the row and nothing worked out here; the person still chooses the source store,
 * and only their submit records a Draft.
 */
export interface TransferProposal {
  /** The store that runs out: the transfer's destination. */
  storeId: string;
  storeName: string;
  productId: string;
  productName: string;
  /** The served suggestion, as served. */
  quantity: string;
  /** The unit the quantity is in (the destination store's own); another store may use another. */
  unit: string;
}

/**
 * The proposal a row makes, or null. Only a trusted figure proposes: a batch or serial product is
 * never trusted (the server's `tracked_product`), so a proposed line needs no batch. No complete day
 * of sales shows Unknown as the suggestion, so it proposes nothing either.
 */
export function proposalOf(row: ReorderSuggestion): TransferProposal | null {
  const unit = row.stockingUnit?.trim();
  const quantity = row.suggestedQuantity;
  if (row.trust.state !== "trusted" || row.coveredDays === 0 || row.storeStatus !== "active") {
    return null;
  }
  if (!unit || quantity === null || !POSITIVE_QUANTITY.test(quantity)) return null;
  return {
    storeId: row.storeId,
    storeName: row.storeName,
    productId: row.productId,
    productName: row.productName,
    quantity,
    unit,
  };
}

/**
 * Whether the person can send into that store from here: with a store selected at the top the API
 * writes transfers from that store only, and otherwise they need another store of their own.
 */
export function canSendInto(
  storeId: string,
  activeStoreId: string | null,
  mine: readonly { id: string }[],
): boolean {
  return activeStoreId === null && mine.some((s) => s.id !== storeId);
}

/** The "New transfer" sheet's address; the proposal travels in the history state, not the URL. */
export const PROPOSAL_HREF = `${transfersPath()}?panel=${TRANSFER_NEW_PANEL}`;

export function proposalState(proposal: TransferProposal): Record<string, TransferProposal> {
  return { [PANEL_DATA]: proposal };
}

const FIELDS = ["storeId", "storeName", "productId", "productName", "quantity", "unit"] as const;

/** The proposal in a history state, or null for anything that is not a whole one. */
export function proposalFrom(state: unknown): TransferProposal | null {
  if (typeof state !== "object" || state === null) return null;
  const held = (state as Record<string, unknown>)[PANEL_DATA];
  if (typeof held !== "object" || held === null) return null;
  const found = held as Record<string, unknown>;
  if (!FIELDS.every((k) => typeof found[k] === "string" && found[k] !== "")) return null;
  return POSITIVE_QUANTITY.test(found.quantity as string)
    ? (found as unknown as TransferProposal)
    : null;
}
