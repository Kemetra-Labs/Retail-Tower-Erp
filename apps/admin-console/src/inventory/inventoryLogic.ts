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
import type { StockMovement } from "@/lib/inventory-queries";

// RT-1752 the read helpers VNext Stock shares live in stock-core; these paths stay for the
// inventory screens and their tests.
export {
  canReadTracking,
  isHiddenSection,
  trackingKindKey,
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

// --- Movement fields ----------------------------------------------------------

/** States with no posting to colour. */
const NEUTRAL_STATES: ReadonlySet<string> = new Set([
  "not_posted",
  "external",
  "erp_absorbed",
  "erp_neutral",
]);

/** The badge modifier an ERPNext posting state reads in; text always carries the meaning. */
const INTEGRATION_TONES: Record<string, string> = {
  confirmed: "badge--success",
  pending: "badge--pending",
  rejected: "badge--danger",
  reconciliation_required: "badge--warning",
};

/**
 * RT-1016: the colour that reinforces a posting state's text. A state with no
 * posting to colour (not posted, from ERPNext, not sent, not recorded) stays neutral; a
 * code this console does not know reads in the danger role, as Unknown does.
 */
export function integrationTone(code: StockMovement["integrationState"]): string {
  if (code === null || code === undefined) return "";
  if (NEUTRAL_STATES.has(code)) return "";
  return INTEGRATION_TONES[code] ?? "badge--danger";
}
