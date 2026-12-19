/**
 * Pricing bundle B (spec 044 §6.1) — the one overlay every sell-path surface applies to its
 * resolved catalogue rows: under `legacy` the Tenant ⊕ Store Override COALESCE stands and the
 * rows return untouched; under `pricing` each row's resolved price/currency is replaced with the
 * Pricing resolver's (null when unpriced/error, so the caller's classifier excludes the row —
 * fail closed, no legacy fallback). `resolved_active` / `resolved_tax_category` are untouched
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

type PricedRow<T extends OverlayRow> = T & {
  readonly resolved_price: string | null;
  readonly resolved_currency: string | null;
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
    const price = prices.get(row.product_id) ?? null;
    return { ...row, resolved_price: price?.price ?? null, resolved_currency: price?.currencyCode ?? null };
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
