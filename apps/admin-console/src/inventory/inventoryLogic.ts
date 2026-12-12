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
import { type ReadErrorKind, messageKeyOf as keyOf } from "@/stock-core/inventoryReadLogic";

// RT-1752 the read helpers VNext Stock shares live in stock-core; these paths stay for the
// inventory screens and their tests.
export {
  type ReadErrorKind,
  canReadInventory,
  integrationStateKey,
  inventoryStatusKey,
  locationLabel,
  movementProductId,
  movementTypeKey,
  isUuid,
  locationKindKey,
  nextCursorOf,
  readErrorKind,
} from "@/stock-core/inventoryReadLogic";

/** `listTrackingIdentities` is owner / tenant_admin only (any other role: 404). */
export const TRACKING_ROLES = ["owner", "tenant_admin"] as const;

export function canReadTracking(role: string | null | undefined): boolean {
  return (TRACKING_ROLES as readonly string[]).includes(role ?? "");
}

// --- Movement fields ----------------------------------------------------------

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

/** A 403 or 404 on an optional section (tracking) means: not for this caller, omit it. */
export function isHiddenSection(kind: ReadErrorKind): boolean {
  return kind === "forbidden" || kind === "not-found";
}
