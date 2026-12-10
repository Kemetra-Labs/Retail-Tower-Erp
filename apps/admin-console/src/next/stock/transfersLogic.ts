import type { ShipmentTransferState } from "@/lib/inventory-queries";
import { type TransferAction, canWriteTransfers } from "@/stock-core/transferWriteLogic";
import type { PillKind } from "../ui";

/**
 * RT-1755 (W3a) Stock > Transfers in VNext: paths, the create panel, the state pills and who sees
 * the view. The classic transfer views read and write for the same three roles (`READ_ROLES` and
 * `MOVE_ROLES` are both owner, tenant_admin and store_manager); the API still decides each store.
 */
export const TRANSFER_NEW_PANEL = "transfer-new";

/** RT-1756 (W3b) each lifecycle action has its own sheet on the record page: `?panel=transfer-<action>`. */
const ACTIONS: readonly TransferAction[] = [
  "approve",
  "dispatch",
  "receive",
  "close",
  "shortClose",
  "cancel",
];

export function actionPanel(action: TransferAction): string {
  return `transfer-${action}`;
}

export function actionOfPanel(panel: string | null | undefined): TransferAction | null {
  const found = ACTIONS.find((a) => actionPanel(a) === panel);
  return found ?? null;
}

/**
 * Actions that move, hold or write off stock ask first, naming the transfer, its stores and the
 * quantities (W3b-1). Cancel and close move nothing: their sheet is the confirmation.
 */
export function asksFirst(action: TransferAction): boolean {
  return action !== "cancel" && action !== "close";
}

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
