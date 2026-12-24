/**
 * RT-1806 D2 (owner-delegated 2026-12-12): what approving a shipment Transfer leaves at its source
 * store, said before the approve and never blocking it. Approve reserves stock and Backend-Core
 * never refuses it for lack of stock (inventory.yaml, approve), so this is a hint only, derived on
 * the client (an accepted exception to "a client never derives a band", low-stock.yaml).
 *
 * Per product, its lines summed (a tracked product has one line per identity):
 * - short: the quantity is above Available To Sell (`availability.availableToSell`);
 * - critical / low: the projected sellable (`sellableQuantity` less the quantity, what the low-stock
 *   list reads once the goods leave) is strictly below the level, banded as LS-2 (critical only
 *   when the level has one);
 * - unknown: a read failed or did not parse, or (for the bands only) the pair has no recorded
 *   movement (the ledger's deterministic zero is not an observed zero, low-stock.yaml UX-13.23);
 *   short is still said at that zero, since Available To Sell is what the reservation takes from.
 * The level resolves as a pair: a store level replaces the tenant level wholesale, a null critical
 * level included. Quantities are exact decimal strings, computed as scaled BigInts, never floats.
 * No React, no fetch.
 */
import type { OnHand, ShipmentTransferLine } from "@/lib/inventory-queries";
import { trimTrailingZeros } from "@/lib/quantity";
import type { ProductStockLevels } from "@/lib/stock-level-queries";

export type ApproveStockNote =
  | { kind: "short"; productId: string; quantity: string; available: string }
  | { kind: "critical" | "low"; productId: string; after: string; level: string }
  | { kind: "unknown"; productId: string };

/** A read per product: its value, or "failed"; absent while loading. */
export type ReadOf<T> = T | "failed" | undefined;

const SIGNED = /^(-?)([0-9]+)(?:\.([0-9]+))?$/;
const SCALE = 4;

function toScaled(value: string): bigint | null {
  const m = SIGNED.exec(value.trim());
  if (!m || (m[3]?.length ?? 0) > SCALE) return null;
  const n = BigInt(m[2] + (m[3] ?? "").padEnd(SCALE, "0"));
  return m[1] === "-" ? -n : n;
}

function fromScaled(n: bigint): string {
  const neg = n < 0n;
  const abs = (neg ? -n : n).toString().padStart(SCALE + 1, "0");
  const int = abs.slice(0, -SCALE);
  const frac = trimTrailingZeros(abs.slice(-SCALE));
  return `${neg ? "-" : ""}${int}${frac ? `.${frac}` : ""}`;
}

/**
 * The quantity each product leaves the source with, its lines summed, in first-line order; null
 * for a product with a quantity that does not read as an exact decimal (said as not known).
 */
function quantityByProduct(
  lines: readonly Pick<ShipmentTransferLine, "tenantProductRef" | "quantity">[],
): Map<string, bigint | null> {
  const out = new Map<string, bigint | null>();
  for (const line of lines) {
    const q = toScaled(line.quantity);
    const sum = out.get(line.tenantProductRef);
    out.set(line.tenantProductRef, q === null || sum === null ? null : (sum ?? 0n) + q);
  }
  return out;
}

/** No recorded movement: every figure is the ledger's zero. */
function untouched(onHand: OnHand): boolean {
  const a = onHand.availability;
  return [
    onHand.quantity,
    a.activeReserved,
    a.inTransitInbound,
    a.inTransitOutbound,
    ...onHand.statusQuantities.map((s) => s.quantity),
  ].every((v) => toScaled(v) === 0n);
}

/** The level that applies at `storeId`: its store level, else the tenant level; null when none. */
function levelAt(
  levels: ProductStockLevels,
  storeId: string,
): { reorderLevel: string; criticalLevel: string | null } | null {
  const store = levels.storeLevels.find((l) => l.storeId === storeId);
  return store ?? levels.tenantLevel ?? null;
}

/** The LS-2 band of `after`; "unknown" when a level does not read as an exact decimal. */
function bandOf(
  after: bigint,
  level: { reorderLevel: string; criticalLevel: string | null },
): { kind: "critical" | "low"; level: string } | "unknown" | null {
  const reorder = toScaled(level.reorderLevel);
  const critical = level.criticalLevel === null ? null : toScaled(level.criticalLevel);
  if (reorder === null || (level.criticalLevel !== null && critical === null)) return "unknown";
  if (critical !== null && after < critical) {
    return { kind: "critical", level: level.criticalLevel ?? "" };
  }
  return after < reorder ? { kind: "low", level: level.reorderLevel } : null;
}

function noteFor(
  productId: string,
  quantity: bigint | null,
  onHand: OnHand | "failed",
  levels: ProductStockLevels | "failed",
  storeId: string,
): ApproveStockNote | null {
  const unknown: ApproveStockNote = { kind: "unknown", productId };
  if (quantity === null || onHand === "failed" || !onHand.availability) return unknown;
  const available = toScaled(onHand.availability.availableToSell);
  const sellable = toScaled(onHand.sellableQuantity);
  if (available === null || sellable === null) return unknown;
  // Short first: Available To Sell is what the reservation takes from, also at the ledger's zero.
  if (quantity > available) {
    return {
      kind: "short",
      productId,
      quantity: fromScaled(quantity),
      available: fromScaled(available),
    };
  }
  // A pair with no recorded movement has no observed figure to band against (UX-13.23).
  if (levels === "failed" || untouched(onHand)) return unknown;
  const level = levelAt(levels, storeId);
  if (!level) return null;
  const after = sellable - quantity;
  const band = bandOf(after, level);
  if (band === "unknown") return unknown;
  return band ? { kind: band.kind, productId, after: fromScaled(after), level: band.level } : null;
}

/**
 * The notes for approving `lines` out of `storeId`, one per product at most; null while any read
 * is still loading (nothing half-known is shown).
 */
export function approveStockNotes(
  lines: readonly Pick<ShipmentTransferLine, "tenantProductRef" | "quantity">[],
  storeId: string,
  onHand: ReadonlyMap<string, ReadOf<OnHand>>,
  levels: ReadonlyMap<string, ReadOf<ProductStockLevels>>,
): ApproveStockNote[] | null {
  const notes: ApproveStockNote[] = [];
  for (const [productId, quantity] of quantityByProduct(lines)) {
    const stock = onHand.get(productId);
    const level = levels.get(productId);
    if (stock === undefined || level === undefined) return null;
    const note = noteFor(productId, quantity, stock, level, storeId);
    if (note) notes.push(note);
  }
  return notes;
}
