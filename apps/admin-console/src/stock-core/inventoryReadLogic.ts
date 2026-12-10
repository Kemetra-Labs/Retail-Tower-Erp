/**
 * RT-1752 the inventory read helpers that the classic inventory screens and VNext Stock share:
 * route ids, the stock status and location-kind words, keyset paging and read-error kinds. Moved
 * from `inventory/inventoryLogic.ts` (RT-728), which re-exports them. No React, no fetch.
 *
 * RT-399: helpers return catalog message keys, never copy.
 */
import type { MessageKey } from "@/i18n";
import { UUID_PATTERN, statusKindOf } from "@/lib/backend-envelope";
import type { InventoryStatus } from "@/lib/inventory-queries";

/** A route id that is not a UUID would be a contract 400: it renders as not-found. */
export function isUuid(value: string | undefined): value is string {
  return value !== undefined && UUID_PATTERN.test(value);
}

/** A code's message key from its map, or the fallback for a code this console does not know. */
export function messageKeyOf(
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
