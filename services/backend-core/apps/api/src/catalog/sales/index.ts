/**
 * The public surface of sale capture (RT-1463): what the ERP posting code asks of sales. Today this
 * directory still sits inside `catalog`; RT-1463 moves it to `apps/api/src/sales/`, where this file
 * becomes the `sales` module's port (RT-1453 convention). Add an export here when another module
 * needs it; a port that touches the database takes the caller's `PoolClient`.
 */
export { SaleTendersNotVisibleError } from "./sale-errors";
export { SaleResponsibilitiesNotVisibleError } from "./sale-responsibilities";
// RT-1463: the sale reads of the ERP posting work-item build (`posting-work-item.projection.ts`).
export {
  loadRefundTenders,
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
export { preCutoverSalesCount } from "./sale-counts";
