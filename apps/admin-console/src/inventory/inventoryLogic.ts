/**
 * RT-728 pure helpers for the inventory read views. No React, no fetch.
 *
 * Truth rules: quantities are the API's exact-decimal strings, rendered as
 * sent and never parsed or summed here. A value the API did not send, or a
 * read that failed, is Unknown, never zero. ERPNext book stock is not shown
 * on these views (it lives on the stock-discrepancy view); `integrationState`
 * is the movement's ERP posting state as the API reports it, nothing more.
 *
 * RT-399: helpers return catalog message keys, never copy.
 */
import type { MessageKey } from "@/i18n";
import type { StockMovement } from "@/lib/inventory-queries";
import { type ReadErrorKind, isUuid, messageKeyOf as keyOf } from "@/stock-core/inventoryReadLogic";

// RT-1752 the read helpers VNext Stock shares live in stock-core; these paths stay for the
// inventory screens and their tests.
export {
  type ReadErrorKind,
  inventoryStatusKey,
  isUuid,
  locationKindKey,
  nextCursorOf,
  readErrorKind,
} from "@/stock-core/inventoryReadLogic";

/**
 * Console roles that may open the inventory views. The API itself checks only
 * tenant membership and store access (non-disclosing 404 outside it); these are
 * the console roles with store-scoped operational reads (as for sales).
 * Navigation gate only, not an authorization decision.
 */
export const READ_ROLES = ["owner", "tenant_admin", "store_manager"] as const;

/** `listTrackingIdentities` is owner / tenant_admin only (any other role: 404). */
export const TRACKING_ROLES = ["owner", "tenant_admin"] as const;

export function canReadInventory(role: string | null | undefined): boolean {
  return (READ_ROLES as readonly string[]).includes(role ?? "");
}

export function canReadTracking(role: string | null | undefined): boolean {
  return (TRACKING_ROLES as readonly string[]).includes(role ?? "");
}

// --- Movement fields ----------------------------------------------------------

const MOVEMENT_TYPE_KEYS: Record<string, MessageKey> = {
  inbound: "inventory.movementType.inbound",
  outbound: "inventory.movementType.outbound",
  adjustment: "inventory.movementType.adjustment",
  transfer_out: "inventory.movementType.transfer_out",
  transfer_in: "inventory.movementType.transfer_in",
  count_correction: "inventory.movementType.count_correction",
};

export function movementTypeKey(code: string): MessageKey {
  return keyOf(MOVEMENT_TYPE_KEYS, code, "inventory.value.unknown");
}

const INTEGRATION_KEYS: Record<string, MessageKey> = {
  not_posted: "inventory.integration.not_posted",
  pending: "inventory.integration.pending",
  confirmed: "inventory.integration.confirmed",
  rejected: "inventory.integration.rejected",
  reconciliation_required: "inventory.integration.reconciliation_required",
  external: "inventory.integration.external",
  erp_absorbed: "inventory.integration.erp_absorbed",
};

/** A missing state is "Not recorded" (the API's null); an unrecognised one is Unknown. */
export function integrationStateKey(code: StockMovement["integrationState"]): MessageKey {
  if (code === null || code === undefined) return "inventory.value.notRecorded";
  return keyOf(INTEGRATION_KEYS, code, "inventory.value.unknown");
}

/** The badge modifier an ERPNext posting state reads in; text always carries the meaning. */
const INTEGRATION_TONES: Record<string, string> = {
  confirmed: "badge--success",
  pending: "badge--pending",
  rejected: "badge--danger",
  reconciliation_required: "badge--warning",
};

/**
 * RT-1016: the colour that reinforces a posting state's text. A state with no
 * posting to colour (not posted, from ERPNext, not recorded) stays neutral; a
 * code this console does not know reads in the danger role, as Unknown does.
 */
export function integrationTone(code: StockMovement["integrationState"]): string {
  if (code === null || code === undefined) return "";
  if (code === "not_posted" || code === "external" || code === "erp_absorbed") return "";
  return INTEGRATION_TONES[code] ?? "badge--danger";
}

const TRACKING_KIND_KEYS: Record<string, MessageKey> = {
  batch: "inventory.tracking.kind.batch",
  serial: "inventory.tracking.kind.serial",
};

export function trackingKindKey(code: string): MessageKey {
  return keyOf(TRACKING_KIND_KEYS, code, "inventory.value.unknown");
}

/** The product a movement belongs to, or undefined for an ad-hoc (null-product) movement. */
export function movementProductId(movement: StockMovement): string | undefined {
  const ref = movement.tenantProductRef;
  return isUuid(ref ?? undefined) ? (ref as string) : undefined;
}

/** A stock location's display name from the store's locations, or undefined when not listed. */
export function locationLabel(
  locations: readonly { id: string; name: string; code: string }[] | undefined,
  id: string,
): string | undefined {
  const found = locations?.find((l) => l.id === id);
  return found ? found.name || found.code : undefined;
}

/** A 403 or 404 on an optional section (tracking) means: not for this caller, omit it. */
export function isHiddenSection(kind: ReadErrorKind): boolean {
  return kind === "forbidden" || kind === "not-found";
}
