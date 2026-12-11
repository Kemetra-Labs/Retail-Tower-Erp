/**
 * RT-1550 follow-up: the logic of the shipment-Transfer switch panel (RT-1517 contract,
 * `getShipmentTransfersSetting` / `setShipmentTransfersSetting`). Pure, so it is tested alone.
 */
import type { MessageKey } from "@/i18n";
import { errorCodeOf } from "@/lib/backend-envelope";

/** Who may read and change the switch; the server enforces it (any other role is a 403). */
export function canManageTransfersSwitch(role: string | null | undefined): boolean {
  return role === "owner" || role === "tenant_admin";
}

const BOUNDARY_KEYS: Readonly<Record<string, MessageKey>> = {
  connector_not_seen: "transfers.activation.unmet.connector_not_seen",
  connector_version_unlisted: "transfers.activation.unmet.connector_version_unlisted",
  erp_back_dated_role_unverified: "transfers.activation.unmet.erp_back_dated_role_unverified",
  transit_warehouse_unmapped: "transfers.activation.unmet.transit_warehouse_unmapped",
};

/** The catalog wording of a readiness boundary; an unknown code reads generically. */
export function boundaryKey(code: string): MessageKey {
  return BOUNDARY_KEYS[code] ?? "transfers.activation.unmet.unknown";
}

export type SwitchOutcome =
  | { kind: "ok" }
  /** No answer: whether the switch changed is unknown. The panel re-reads the server. */
  | { kind: "failed" }
  | { kind: "rejected"; messageKey: MessageKey; code?: string };

/** A PUT result as the panel words it. Typed 409s by code, everything else by status. */
export function classifySwitch(result: { status: number; error?: unknown }): SwitchOutcome {
  if (result.status === 200) return { kind: "ok" };
  const code = errorCodeOf(result.error);
  const codeText = typeof code === "string" ? code : undefined;
  if (result.status === 409 && codeText === "shipment_transfers_readiness_unmet") {
    return {
      kind: "rejected",
      messageKey: "transfers.activation.refused.notReady",
      code: codeText,
    };
  }
  if (result.status === 409 && codeText === "shipment_transfers_in_flight") {
    return {
      kind: "rejected",
      messageKey: "transfers.activation.refused.inFlight",
      code: codeText,
    };
  }
  if (result.status === 403) {
    return {
      kind: "rejected",
      messageKey: "transfers.activation.refused.forbidden",
      code: codeText,
    };
  }
  return { kind: "rejected", messageKey: "transfers.activation.refused.generic", code: codeText };
}
