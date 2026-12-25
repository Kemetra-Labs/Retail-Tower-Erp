/**
 * RT-1752 the inventory read helpers that the classic inventory screens and VNext Stock share:
 * route ids, the stock status and location-kind words, keyset paging and read-error kinds. Moved
 * from `inventory/inventoryLogic.ts` (RT-728), which re-exports them. No React, no fetch.
 *
 * RT-399: helpers return catalog message keys, never copy.
 */
import type { MessageKey } from "@/i18n";
import { UUID_PATTERN, statusKindOf } from "@/lib/backend-envelope";
import type { InventoryStatus, OnHand, StockMovement } from "@/lib/inventory-queries";

/** A route id that is not a UUID would be a contract 400: it renders as not-found. */
export function isUuid(value: string | undefined): value is string {
  return value !== undefined && UUID_PATTERN.test(value);
}

/** A code's message key from its map, or the fallback for a code this console does not know. */
function messageKeyOf(
  map: Record<string, MessageKey>,
  code: string,
  fallback: MessageKey,
): MessageKey {
  return Object.hasOwn(map, code) ? map[code] : fallback;
}

const STATUS_KEYS: Record<string, MessageKey> = {
  sellable: "inventory.status.sellable",
  return_inspection: "inventory.status.return_inspection",
  quality_hold: "inventory.status.quality_hold",
  damaged: "inventory.status.damaged",
  expired: "inventory.status.expired",
  recall_hold: "inventory.status.recall_hold",
};

export function inventoryStatusKey(code: InventoryStatus | string): MessageKey {
  return messageKeyOf(STATUS_KEYS, code, "inventory.value.unknown");
}

const LOCATION_KIND_KEYS: Record<string, MessageKey> = {
  primary: "inventory.locations.kind.primary",
  storage: "inventory.locations.kind.storage",
};

export function locationKindKey(code: string): MessageKey {
  return messageKeyOf(LOCATION_KIND_KEYS, code, "inventory.value.unknown");
}

/** getNextPageParam: a null cursor stops paging (undefined in TanStack v5). */
export function nextCursorOf(page: { nextCursor?: string | null }): string | undefined {
  return page.nextCursor ?? undefined;
}

export type ReadErrorKind =
  | "not-found"
  | "forbidden"
  | "session"
  | "rejected"
  | "rate-limited"
  | "generic";

const READ_KINDS: Record<number, ReadErrorKind> = {
  400: "rejected",
  401: "session",
  403: "forbidden",
  404: "not-found",
  429: "rate-limited",
};

export function readErrorKind(status: number): ReadErrorKind {
  return statusKindOf(READ_KINDS, status);
}

// --- RT-1806 S-B1: moved from inventory/inventoryLogic.ts (RT-728), which re-exports them ---

/**
 * Console roles that may open the inventory views. The API itself checks only
 * tenant membership and store access (non-disclosing 404 outside it); these are
 * the console roles with store-scoped operational reads (as for sales).
 * Navigation gate only, not an authorization decision.
 */
const READ_ROLES = ["owner", "tenant_admin", "store_manager"] as const;

export function canReadInventory(role: string | null | undefined): boolean {
  return (READ_ROLES as readonly string[]).includes(role ?? "");
}

const MOVEMENT_TYPE_KEYS: Record<string, MessageKey> = {
  inbound: "inventory.movementType.inbound",
  outbound: "inventory.movementType.outbound",
  adjustment: "inventory.movementType.adjustment",
  transfer_out: "inventory.movementType.transfer_out",
  transfer_in: "inventory.movementType.transfer_in",
  count_correction: "inventory.movementType.count_correction",
};

export function movementTypeKey(code: string): MessageKey {
  return messageKeyOf(MOVEMENT_TYPE_KEYS, code, "inventory.value.unknown");
}

const INTEGRATION_KEYS: Record<string, MessageKey> = {
  not_posted: "inventory.integration.not_posted",
  pending: "inventory.integration.pending",
  confirmed: "inventory.integration.confirmed",
  rejected: "inventory.integration.rejected",
  reconciliation_required: "inventory.integration.reconciliation_required",
  external: "inventory.integration.external",
  erp_absorbed: "inventory.integration.erp_absorbed",
  erp_neutral: "inventory.integration.erp_neutral",
};

/** A missing state is "Not recorded" (the API's null); an unrecognised one is Unknown. */
export function integrationStateKey(code: StockMovement["integrationState"]): MessageKey {
  if (code === null || code === undefined) return "inventory.value.notRecorded";
  return messageKeyOf(INTEGRATION_KEYS, code, "inventory.value.unknown");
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

// --- RT-1806 S-B2: moved from inventory/ (RT-728, RT-1579), which imports them from here ---

/** `listTrackingIdentities` is owner / tenant_admin only (any other role: 404). */
const TRACKING_ROLES = ["owner", "tenant_admin"] as const;

export function canReadTracking(role: string | null | undefined): boolean {
  return (TRACKING_ROLES as readonly string[]).includes(role ?? "");
}

const TRACKING_KIND_KEYS: Record<string, MessageKey> = {
  batch: "inventory.tracking.kind.batch",
  serial: "inventory.tracking.kind.serial",
};

export function trackingKindKey(code: string): MessageKey {
  return messageKeyOf(TRACKING_KIND_KEYS, code, "inventory.value.unknown");
}

/** A 403 or 404 on an optional section (tracking) means: not for this caller, omit it. */
export function isHiddenSection(kind: ReadErrorKind): boolean {
  return kind === "forbidden" || kind === "not-found";
}

/**
 * A decimal string below zero: the API's own sign, read, never parsed. A
 * negative zero is not below zero, and a missing value is not negative.
 */
export function isNegative(value: unknown): boolean {
  return typeof value === "string" && value.trim().startsWith("-") && /[1-9]/.test(value);
}

export type InsightKind = "allSellable" | "otherStatuses";

/**
 * What an on-hand balance means (modern concept 2/6, rule 4), or null while its read is not ready,
 * a re-read has failed, or the balance is negative (its own warning carries that). Reads only which
 * statuses the API listed: no quantity is parsed, summed or compared.
 */
export function insightOf(onHand: {
  data?: OnHand;
  inlineError?: unknown;
}): InsightKind | null {
  const data = onHand.data;
  if (!data || onHand.inlineError) return null;
  if (data.negativeBalance) return null;
  const rows = data.statusQuantities;
  if (rows.length === 0) return null;
  return rows.some((row) => row.inventoryStatus !== "sellable") ? "otherStatuses" : "allSellable";
}
