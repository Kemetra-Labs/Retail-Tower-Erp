/**
 * The public surface of `offers` (RT-1453): the only file other api modules import (besides
 * `offers.module.ts`). Everything else in this directory is internal. Add an export here when
 * another module needs it; a port that touches the database takes the caller's `PoolClient`.
 * `tools/module-boundaries` enforces this.
 */
export { rebuildOfferPackForCatalogChanges, rebuildOfferPackForStoreChange } from "./offer-pack.rebuild";
export { countOffersInPackOfStore } from "./store-offer-pack";
export { offersNameCategory } from "./offer-category-use";
/** Pricing bundle B: the Offer Pack pricing-currency port Offers declares and Pricing implements (inverted port). */
export {
  OFFER_PACK_PRICING_CURRENCY_PORT,
  type OfferPackPricingCurrencyPort,
} from "./offer-pack-pricing-currency.port";
