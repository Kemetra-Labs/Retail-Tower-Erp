/**
 * Pricing bundle B (spec 044 §6.1) — what the Offer Pack read needs from Pricing, declared by
 * Offers (an inverted port, the RT-1525 pattern): Catalog already imports the offers port, so
 * Offers may not import Catalog's sell-path pricing port, and Pricing imports neither Offers nor
 * the reverse. Offers declares this one-method interface and its DI token; Pricing implements it
 * (`pricing/pricing-sell-path.adapter.ts`, beside Catalog's port) and provides the token from the
 * root `@Global()` module only the composition root imports. The method takes the caller's
 * `PoolClient`, so the authority read runs in the Pack read's transaction.
 */
import type { PoolClient } from "pg";

/** The DI token Pricing provides {@link OfferPackPricingCurrencyPort} under. */
export const OFFER_PACK_PRICING_CURRENCY_PORT = "OFFER_PACK_PRICING_CURRENCY_PORT";

export interface OfferPackPricingCurrencyPort {
  /**
   * The currency the store prices in under Pricing authority: the retail Book's currency, or null
   * when the tenant is on `pricing` but has no Book (the Pack then carries no offers, fail
   * closed). `undefined` when the tenant serves legacy prices (`legacy` / `cutover_in_progress`):
   * the caller keeps its legacy resolved-currency read. A missing/unknown authority row throws
   * (a 500), never silently legacy.
   */
  pricingCurrency(client: Pick<PoolClient, "query">, tenantId: string): Promise<string | null | undefined>;
}
