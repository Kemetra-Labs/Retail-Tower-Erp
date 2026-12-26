/**
 * The public surface of `catalog` (RT-1453): the only file other api modules import (besides
 * `catalog.module.ts`). Everything else in this directory is internal. Add an export here when
 * another module needs it; a port that touches the database takes the caller's `PoolClient`.
 * `tools/module-boundaries` enforces this.
 */
export {
  isTenantProduct,
  liveProductsOfCategories,
  tenantProductLiveness,
  trackingModesOfProducts,
} from "./product-lookups";
export { catalogChangeLogHead, changeLogPairsSince, legacyPriceHistoryCount, liveProductIds, readLegacyPrices } from "./legacy-price-reads";
export { lockProductProfiles } from "./tracking-profile/tracking-profile-lock";
export { readStoreProductTracking, type StoreProductTracking } from "./store-resolution/store-product-tracking";
export { productNamesByIds, productTrackingProfiles, tenantProductVisible } from "./product-lookups";
export { productsWithCategories, type ProductCategoryName } from "./product-lookups";
export { PRODUCT_SALE_LINES_PORT, type ProductSaleLinesPort } from "./tracking-profile/product-sale-lines.port";
/**
 * RT-1577: one keyset page of a store's sellable catalogue with each product's low-stock level, read by the POS
 * availability snapshot (inventory) on the caller's client. The same product set as the catalogue read-down.
 * RT-1600: `readStoreSellableProducts` applies the same rule to a few named products (the W9 accept re-check).
 */
export { readStoreSellablePage, readStoreSellableProducts } from "./store-resolution/store-sellable-page";
/**
 * Pricing bundle B: the sell-path pricing port Catalog declares and Pricing implements (inverted
 * port, RT-1525 — Catalog may not import Pricing). Inventory's availability reads pass the
 * injected port into `readStoreSellablePage` / `readStoreSellableProducts`.
 */
export {
  PricingAuthorityMissingError,
  SELL_PATH_PRICING_PORT,
  type ReadStateOptions,
  type SellPathPrice,
  type SellPathPricingPort,
  type SellPathPricingState,
  type ShadowPairClass,
  type ShadowRow,
  type ShadowTally,
} from "./store-resolution/sell-path-pricing.port";
// RT-1463: the product facts of a purchase line are catalog reads, kept apart from the ERP purchase posting port.
export { purchaseProductFacts, type PurchaseProductFacts } from "./product-lookups";
// RT-1463: the catalogue relation fragment the ERP sync module composes (owner decision 18345).
// RTV-147: and the product's barcodes and SKUs, for the item setup feed.
export { MAX_IDENTIFIERS, productIdentifiersJsonSql, tenantProductsRelationSql } from "./product-sql";
/**
 * RT-1840: the inventory reorder suggestions' catalog reads, on the caller's client: which store × product pairs a store
 * carries (the low-stock evaluated-pair rule) with their names, and the product lost demand over a window of business days.
 */
export { availableStoreProducts } from "./store-resolution/available-store-products";
// RTV-143: the catalog facts of pairs that hold stock, withdrawn products included.
export { storeProductStatuses, type StoreProductStatus } from "./store-resolution/store-product-status";
export { lostProductDemandInWindows } from "./lost-demand/lost-demand-window";
/** Pricing bundle B: the read-down's emitted amount rendering, for the equivalence sweep's wire-amount check. */
export { normalizeAmount } from "./read-down/read-down.toBody";
// RTV-28: what a write-off is worth: the store's current price of named products, inactive and retired ones included.
export { readStoreProductPrices } from "./store-resolution/store-product-prices";
// RTV-133: the VAT category a posting intent keeps, and the products that have none that can be posted.
export { countProductsWithoutVatCategory, readVatTreatments, type ProductsWithoutVatCategory } from "./vat-treatment";
export { lockLegacyOverrides, lockLegacyProducts, reverseProjectPrice } from "./legacy-price-rollback";
