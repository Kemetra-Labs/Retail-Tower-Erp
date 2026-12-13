/**
 * The public surface of `catalog` (RT-1453): the only file other api modules import (besides
 * `catalog.module.ts`). Everything else in this directory is internal. Add an export here when
 * another module needs it; a port that touches the database takes the caller's `PoolClient`.
 * `tools/module-boundaries` enforces this.
 */
export { listActiveWarehouseRefsOfStore } from "./erpnext-warehouse-map/store-warehouse-refs";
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
/**
 * RT-1691 (W10 I-10b): what the purchasing module needs from the catalog and the ERP posting side, on the caller's
 * client: product facts, the confirmed ERPNext Item and store warehouse references frozen at intent creation, the
 * purchase posting intent write and the posting state read.
 */
export {
  PURCHASE_FEED_PORT,
  countOpenPurchasePostings,
  insertPurchasePosting,
  purchaseItemRefs,
  purchasePostingStates,
  purchaseStoreWarehouseRef,
  type PurchaseFeedPort,
  type PurchasePostingKind,
  type PurchasePostingRow,
  type PurchasePostingSource,
} from "./erpnext-posting/purchase-posting.port";
// RT-1463: the product facts of a purchase line are catalog reads, kept apart from the ERP posting port above.
export { purchaseProductFacts, type PurchaseProductFacts } from "./product-lookups";
/**
 * RT-1702 (W10 RT-1684 slice II): the books cutover tables and their opening posting rows, for the Console module
 * (`books-cutover`), on the caller's client. The feed's holds and the release after a part posts stay in the catalog.
 */
export {
  cutoverHeldSales,
  cutoverPartStates,
  insertCutoverBatch,
  insertOpeningPart,
  latestCutoverBatch,
  settleReplacedBatch,
  type CutoverPartState,
} from "./books-cutover/books-cutover.store";
// RT-1463: the sales inverted port the ERP posting side provides (the sale posting state, the tracking edge map).
export { SALE_ERP_PORT, type SaleErpPort } from "./sales";
// RT-1463: the pre-cutover sales count is a sales read (moved from the books cutover store).
export { preCutoverSalesCount } from "./sales";
