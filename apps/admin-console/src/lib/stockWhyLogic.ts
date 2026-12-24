/**
 * RTV-54 pure rules of the "why this number" panel. No React, no fetch, no figure computed: a
 * served code only chooses words. A code this build does not know is never read as good news: an
 * unknown reason is still "not trusted", and an unknown cause or movement is left out or "other".
 */
import type { MessageKey } from "@/i18n";
import type { ReorderExplanation } from "@/lib/reorder-suggestions-queries";

type Trust = ReorderExplanation["trust"];
type CauseCode = ReorderExplanation["causes"][number]["code"];
type MovementKind = ReorderExplanation["movements"][number]["kind"];

const REASONS: Record<NonNullable<Trust["reason"]>, MessageKey> = {
  tracked_product: "stockWhy.reason.tracked",
  last_count_not_applied: "stockWhy.reason.countRefused",
  count_waiting_for_approval: "stockWhy.reason.countWaiting",
  never_counted: "stockWhy.reason.neverCounted",
  sales_do_not_lower_stock: "stockWhy.reason.salesOff",
  sales_not_in_stock: "stockWhy.reason.salesMissing",
  sale_held_back: "stockWhy.reason.saleHeld",
  sales_waiting_on_till: "stockWhy.reason.till",
  erp_movement_not_in_stock: "stockWhy.reason.erp",
  count_unclear: "stockWhy.reason.countUnclear",
  stock_below_zero: "stockWhy.reason.belowZero",
};

const CAUSES: Record<CauseCode, MessageKey> = {
  selling_faster: "stockWhy.cause.sellingFaster",
  transferred_out: "stockWhy.cause.transferredOut",
  returned_to_supplier: "stockWhy.cause.returnedToSupplier",
  corrected_down: "stockWhy.cause.correctedDown",
  sold_more_than_received: "stockWhy.cause.soldMore",
  no_delivery: "stockWhy.cause.noDelivery",
};

const KINDS: Record<MovementKind, MessageKey> = {
  sold: "stockWhy.kind.sold",
  customer_returns: "stockWhy.kind.customerReturns",
  delivered: "stockWhy.kind.delivered",
  returned_to_supplier: "stockWhy.kind.returnedToSupplier",
  transferred_in: "stockWhy.kind.transferredIn",
  transferred_out: "stockWhy.kind.transferredOut",
  count_corrections: "stockWhy.kind.countCorrections",
  other: "stockWhy.kind.other",
};

const lookup = (map: Readonly<Record<string, MessageKey>>, code: string): MessageKey | undefined =>
  Object.hasOwn(map, code) ? map[code] : undefined;

/** Trusted only when the server says exactly that, and gives no reason against it. */
export const isTrusted = (trust: Trust): boolean =>
  trust.state === "trusted" && trust.reason === null;

export const untrustedReasonKey = (code: string): MessageKey =>
  lookup(REASONS, code) ?? "stockWhy.reason.other";

export const reasonKey = (trust: Trust): MessageKey => untrustedReasonKey(trust.reason ?? "");

/**
 * The reason a list row says beside its figure. Null for a trusted row, and for the two reasons
 * said once elsewhere: the note above the list (sales off) and the row's own figure (below zero).
 */
export function rowReasonKey(trust: Trust): MessageKey | null {
  if (isTrusted(trust)) return null;
  if (trust.reason === "sales_do_not_lower_stock" || trust.reason === "stock_below_zero") {
    return null;
  }
  return reasonKey(trust);
}

export const causeKey = (code: string): MessageKey | undefined => lookup(CAUSES, code);

export const movementKey = (kind: string): MessageKey =>
  lookup(KINDS, kind) ?? "stockWhy.kind.other";
