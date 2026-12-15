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
export { PRODUCT_SALE_LINES_PORT, type ProductSaleLinesPort } from "./tracking-profile/product-sale-lines.port";
/**
 * RT-1577: one keyset page of a store's sellable catalogue with each product's low-stock level, read by the POS
 * availability snapshot (inventory) on the caller's client. The same product set as the catalogue read-down.
 * RT-1600: `readStoreSellableProducts` applies the same rule to a few named products (the W9 accept re-check).
 */
export { readStoreSellablePage, readStoreSellableProducts } from "./store-resolution/store-sellable-page";
// RT-1463: the product facts of a purchase line are catalog reads, kept apart from the ERP purchase posting port.
export { purchaseProductFacts, type PurchaseProductFacts } from "./product-lookups";
// RT-1463: the catalogue relation fragment the ERP sync module composes (owner decision 18345).
export { tenantProductsRelationSql } from "./product-sql";
/**
 * RT-1840: the inventory reorder suggestions' catalog reads, on the caller's client: which store × product pairs a store
 * carries (the low-stock evaluated-pair rule) with their names, and the product lost demand over a window of business days.
 */
export { availableStoreProducts } from "./store-resolution/available-store-products";
export { lostProductDemandInWindows } from "./lost-demand/lost-demand-window";
