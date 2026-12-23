/**
 * Pricing bundle B (spec 044 §6.1) — the one overlay every sell-path surface applies to its
 * resolved catalogue rows: under `legacy` the Tenant ⊕ Store Override COALESCE stands and the
 * rows return untouched; under `pricing` each row's resolved price/currency is replaced with the
 * Pricing resolver's (null when unpriced/error — fail closed, no legacy fallback) and
 * `pricing_status` says which. `resolved_active` / `resolved_tax_category` are untouched
 * either way: the store override still governs them under Pricing.
 */
import type { PoolClient } from "pg";

import type { SellPathPricingPort, SellPathPricingState } from "./sell-path-pricing.port";

/** A resolved catalogue row the overlay can price: its product and its legacy resolved price. */
interface OverlayRow {
  readonly product_id: string;
  readonly resolved_price?: string | null;
  readonly resolved_currency?: string | null;
}

/** What Pricing answered for a row it priced; absent on a row served under `legacy`. */
export type PricingStatus = "priced" | "unpriced" | "error";

type PricedRow<T extends OverlayRow> = T & {
  readonly resolved_price: string | null;
  readonly resolved_currency: string | null;
  readonly pricing_status?: PricingStatus;
};

/**
 * The rows priced under an already-read authority `state` at `instant` (the read-down reads the
 * state itself, for its cursor and `pricingAuthority` emission, and overlays with the same one).
 */
export async function overlaySellPathPrices<T extends OverlayRow>(
  pricing: SellPathPricingPort,
  client: PoolClient,
  tenantId: string,
  storeId: string,
  state: SellPathPricingState,
  instant: Date,
  rows: readonly T[],
): Promise<Array<PricedRow<T>>> {
  if (state.servedAuthority !== "pricing" || rows.length === 0) return rows as Array<PricedRow<T>>;
  const prices = await pricing.resolvePrices(client, {
    tenantId,
    storeId,
    productIds: rows.map((row) => row.product_id),
    state,
    instant,
  });
  return rows.map((row) => {
    const answer = prices.get(row.product_id) ?? null;
    if (answer === null || answer === "error") {
      return { ...row, resolved_price: null, resolved_currency: null, pricing_status: answer ?? "unpriced" };
    }
    return { ...row, resolved_price: answer.price, resolved_currency: answer.currencyCode, pricing_status: "priced" };
  });
}

/**
 * The rows priced under the tenant's current authority, read once on the caller's client in its
 * transaction. A missing authority row throws (fail closed, never legacy).
 */
export async function priceRowsUnderAuthority<T extends OverlayRow>(
  pricing: SellPathPricingPort,
  client: PoolClient,
  tenantId: string,
  storeId: string,
  rows: readonly T[],
): Promise<Array<PricedRow<T>>> {
  const instant = new Date();
  const state = await pricing.readState(client, tenantId, storeId, instant);
  return overlaySellPathPrices(pricing, client, tenantId, storeId, state, instant, rows);
}
