/**
 * The public surface of `sales` (RT-1463, RT-1453 convention): the only file other api modules import, besides the
 * root `*.module.ts` files. Moved out of `catalog` in RT-1463 PR 3a. Add an export here when another module needs
 * it; a port that touches the database takes the caller's `PoolClient`.
 */
export { SaleTendersNotVisibleError } from "./sale-errors";
export { SaleResponsibilitiesNotVisibleError } from "./sale-responsibilities";
// RT-1463: the sale reads of the ERP posting work-item build (`posting-work-item.projection.ts`).
export {
  loadRefundTenders,
  readPostingCreditAllocation,
  loadSaleTenders,
  readPostingResponsibilities,
  readPostingReturnLines,
  readPostingReversalSource,
  readPostingSaleHead,
  readPostingSaleLines,
  ReturnTendersNotVisibleError,
  type PostingSaleLine,
} from "./posting-reads";
export { loadReturnPromotionShares } from "./return-promotion-shares";
// RT-1463: sale-table SQL for the ERP posting statements that must stay one statement (listed in
// test/catalog/sales/sql-fragment-inventory.unit.spec.ts).
export { firstResponsibilityPayerRefSql, saleLinesRelationSql, saleResponsibilityHoldSql, salesRelationSql } from "./posting-sql";
// RT-1463: the inverted port the ERP posting side provides to sales (`erpnext-posting/sale-erp-port.module.ts`).
export { SALE_ERP_PORT, type SaleErpPort, type SalePostingState } from "./sale-erp.port";
// RT-1463: the pre-cutover sales count the books cutover reads (moved from its store).
export { preCutoverSalesCount, salesDocumentsFrom } from "./sale-counts";

export {
  firstSaleDate,
  readStoreSalesPeriods,
  type StoreSalesFactRow,
  type StoreSalesLineRow,
} from "./store-sales-change";

// RTV-167: the console sales by product and payment type.
export {
  readSalesByProduct,
  type ProductSalesMoneyRow,
  type ProductSalesPosition,
  type ProductSalesRow,
} from "./sales-by-product";
