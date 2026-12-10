import type { ShipmentTransferState } from "@/lib/inventory-queries";
import { canWriteTransfers } from "@/stock-core/transferWriteLogic";
import type { PillKind } from "../ui";

/**
 * RT-1755 (W3a) Stock > Transfers in VNext: paths, the create panel, the state pills and who sees
 * the view. The classic transfer views read and write for the same three roles (`READ_ROLES` and
 * `MOVE_ROLES` are both owner, tenant_admin and store_manager); the API still decides each store.
 */
export const TRANSFER_NEW_PANEL = "transfer-new";

export function transfersPath(transferId?: string): string {
  return transferId ? `/next/stock/transfers/${transferId}` : "/next/stock/transfers";
}

export function canSeeTransfers(role: string | null | undefined): boolean {
  return canWriteTransfers(role);
}

/** Only goods on the road read as pending; an unknown state reads as unknown (classic tones). */
const PILLS: Readonly<Record<ShipmentTransferState, PillKind>> = {
  draft: "info",
  approved: "info",
  in_transit: "warn",
  partially_received: "warn",
  received: "ok",
  closed: "ok",
  cancelled: "unknown",
};

export function transferPill(state: string): PillKind {
  return Object.hasOwn(PILLS, state) ? PILLS[state as ShipmentTransferState] : "crit";
}
