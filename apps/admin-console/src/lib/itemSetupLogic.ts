import type {
  ItemSetupProduct,
  ItemSetupStatus,
  NeedsDecisionReason,
} from "@/lib/item-setup-queries";

/** RTV-147 pure rules of the item setup page. No React, no fetch, no copy. */

/** In the order a product moves through them, what needs a person first. */
export const SETUP_STATUSES = [
  "needs_decision",
  "suggested",
  "ready",
  "waiting",
  "linked",
] as const satisfies readonly ItemSetupStatus[];

export const isSetupStatus = (value: unknown): value is ItemSetupStatus =>
  (SETUP_STATUSES as readonly unknown[]).includes(value);

/** The contract's bounds of one write. */
export const SETUP_MAX_PRODUCTS = 100;
export const SETUP_MAX_UNIT = 32;

export interface SetupFilter {
  status?: ItemSetupStatus;
  reason?: NeedsDecisionReason;
}

/**
 * The list's filter from the URL. A status or reason this build does not know is dropped, never
 * sent, and a reason counts only beside `needs_decision` (the contract refuses it elsewhere).
 */
export function setupFilterOf(
  params: URLSearchParams,
  isReason: (value: string) => value is NeedsDecisionReason,
): SetupFilter {
  const status = params.get("status");
  if (!isSetupStatus(status)) return {};
  const reason = params.get("reason");
  if (status !== "needs_decision" || reason === null || !isReason(reason)) return { status };
  return { status, reason };
}

/**
 * Whether choosing a unit does anything for this product: it has no stock record with a unit (the
 * unit of its stock records always wins), so either nobody chose one yet or the chosen one shows.
 */
export function takesUnit(p: Pick<ItemSetupProduct, "reason" | "units" | "chosenUnit">): boolean {
  if (p.units.length === 0) return p.reason === "unit_unknown";
  return p.chosenUnit !== null && p.units.length === 1 && p.units[0] === p.chosenUnit;
}

/** A unit as typed: outer spaces dropped, or null when it is empty or too long to send. */
export function cleanUnit(value: string): string | null {
  const unit = value.trim();
  return unit === "" || [...unit].length > SETUP_MAX_UNIT ? null : unit;
}
