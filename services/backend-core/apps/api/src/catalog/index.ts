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
export { catalogChangeLogHead, legacyPriceHistoryCount, readLegacyPrices } from "./legacy-price-reads";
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
// RT-1463: the product facts of a purchase line are catalog reads, kept apart from the ERP posting port above.
export { purchaseProductFacts, type PurchaseProductFacts } from "./product-lookups";
// RT-1463: the sales inverted port the ERP posting side provides (the sale posting state, the tracking edge map).
export { SALE_ERP_PORT, type SaleErpPort } from "./sales";
// RT-1463: the pre-cutover sales count is a sales read (moved from the books cutover store).
export { preCutoverSalesCount } from "./sales";
/**
 * RT-1463: what the ERP sync module (`erp-sync`) reads from sales and the catalogue: the sales read port of the
 * posting work item and its SQL fragments (owner decisions 18302, 18321), and the catalogue relation fragment
 * (18345). The sales names move to `sales/index.ts` with the sales module (RT-1463 PR 3a).
 */
export {
  firstResponsibilityPayerRefSql,
  loadRefundTenders,
  loadReturnPromotionShares,
  loadSaleTenders,
  readPostingResponsibilities,
  readPostingReturnLines,
  readPostingReversalSource,
  readPostingSaleHead,
  readPostingSaleLines,
  ReturnTendersNotVisibleError,
  SaleResponsibilitiesNotVisibleError,
  saleLinesRelationSql,
  saleResponsibilityHoldSql,
  salesRelationSql,
  SaleTendersNotVisibleError,
  type PostingSaleLine,
  type SalePostingState,
} from "./sales";
export { tenantProductsRelationSql } from "./product-sql";
