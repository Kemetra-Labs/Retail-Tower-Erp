/**
 * RTV-28 — the current selling price of a few named products at one store, for what a write-off is worth.
 *
 * It follows the tenant's pricing authority like the sell path does (`sell-path-pricing.port.ts`): under `legacy` the
 * Tenant ⊕ Store Override price, under `pricing` the Pricing resolver's, never a mix. Unlike `readStoreSellableProducts`
 * it also prices a product that is inactive or retired at the store: such goods are still written off. A product with no
 * price, or a tenant whose authority row is missing, reads null: the caller treats it as unknown, never as free.
 *
 * Runs on the caller's tenant-scoped client. It pins `app.current_store` to the store for the read, transaction-local,
 * and puts the caller's value back.
 */
import type { PoolClient } from "pg";

import { PricingAuthorityMissingError, type SellPathPrice, type SellPathPricingPort } from "./sell-path-pricing.port";
import { pinOverrideStore, RESOLVED_STORE_COLUMNS_SQL, storeOverrideJoinSql } from "./store-product-resolution";

/** A price that a data defect hides is as unknown as a missing one. */
function knownPrice(price: SellPathPrice | "error" | null | undefined): SellPathPrice | null {
  return price === undefined || price === "error" ? null : price;
}

export async function readStoreProductPrices(
  client: PoolClient,
  pricing: SellPathPricingPort,
  input: { readonly tenantId: string; readonly storeId: string; readonly productIds: readonly string[] },
): Promise<ReadonlyMap<string, SellPathPrice | null>> {
  const { tenantId, storeId } = input;
  const productIds = [...new Set(input.productIds.map((id) => id.toLowerCase()))];
  const unpriced = new Map<string, SellPathPrice | null>(productIds.map((id) => [id, null]));
  if (productIds.length === 0) return unpriced;
  const instant = new Date();
  try {
    const state = await pricing.readState(client, tenantId, storeId, instant);
    if (state.servedAuthority === "pricing") {
      const prices = await pricing.resolvePrices(client, { tenantId, storeId, productIds, state, instant });
      return new Map(productIds.map((id) => [id, knownPrice(prices.get(id))]));
    }
  } catch (err) {
    if (err instanceof PricingAuthorityMissingError) return unpriced;
    throw err;
  }
  const before = await client.query<{ store: string | null }>(`SELECT current_setting('app.current_store', true) AS store`);
  await pinOverrideStore(client, storeId);
  const r = await client.query<{ id: string; resolved_price: string | null; resolved_currency: string | null }>(
    `SELECT tp.id::text AS id, ${RESOLVED_STORE_COLUMNS_SQL}
       FROM tenant_products tp
       ${storeOverrideJoinSql("$2::uuid")}
      WHERE tp.tenant_id = $1::uuid AND tp.id = ANY($3::uuid[])`,
    [tenantId, storeId, productIds],
  );
  await client.query(`SELECT set_config('app.current_store', $1, true)`, [before.rows[0]?.store ?? ""]);
  for (const row of r.rows) {
    if (row.resolved_price !== null && row.resolved_currency !== null) {
      unpriced.set(row.id, { price: row.resolved_price, currencyCode: row.resolved_currency.trim() });
    }
  }
  return unpriced;
}
