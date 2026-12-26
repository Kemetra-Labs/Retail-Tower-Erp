/**
 * The public surface of `erp-sync` (RT-1463): the ERPNext sync side split out of `catalog` (owner decision, RT-1463
 * comment 18302) with the tables it owns (`erpnext_*`, `erp_stock_import_*`, `inventory_anchor(s|_lines)`,
 * `books_cutover_*`). The only file other api modules import, besides its root `*.module.ts` files. A port that
 * touches the database takes the caller's `PoolClient`. `tools/module-boundaries` enforces this.
 */
export { listActiveWarehouseRefsOfStore } from "./erpnext-warehouse-map/store-warehouse-refs";
/**
 * RT-1691 (W10 I-10b): what the purchasing module needs from the catalog and the ERP posting side, on the caller's
 * client: product facts, the confirmed ERPNext Item and store warehouse references frozen at intent creation, the
 * purchase posting intent write and the posting state read.
 */
export {
  PURCHASE_FEED_PORT,
  addPostingWaits,
  countOpenPurchasePostings,
  insertPurchasePosting,
  purchaseItemRefs,
  purchasePostingOutcomesRelationSql,
  purchasePostingStates,
  purchaseStoreWarehouseRef,
  type PurchaseFeedPort,
  type PurchasePostingKind,
  type PurchasePostingRow,
  type PurchasePostingSource,
  type PurchaseResend,
  type RefusedPurchasePosting,
} from "./erpnext-posting/purchase-posting.port";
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
  completeEmptyOpening,
  openingCarriedInvoicesRelationSql,
  offerOpeningPartsAgain,
  OPENING_SOURCE_SYSTEM,
  openingStockBodies,
  settleReplacedBatch,
  type CutoverPartState,
  type OpeningStockBody,
} from "./books-cutover/books-cutover.store";
/** RTV-81: the day the tenant's books start (migration 0179), for the same Console module. */
export {
  bookHistoryFigures,
  insertBooksStart,
  latestBooksStart,
  mayHaveErpDocument,
  type BooksStartRow,
  type DocumentBeforeStart,
} from "./books-cutover/books-start.store";
/**
 * RTV-42: the tenant's latest supplier balances read from ERPNext, as query relations, and the state of that reading.
 * RTV-87: what the same report says about the books. RTV-90: the opening documents ERPNext holds.
 */
export {
  latestErpBooksReport,
  latestOpeningDocuments,
  requestSupplierBalanceReading,
  supplierBalanceDocumentsRelationSql,
  supplierBalanceReadingRelationSql,
  supplierBalanceReadingState,
  supplierBalanceTotalsRelationSql,
  type ErpBooksReport,
  type OpeningDocument,
  type OpeningDocumentsReport,
  type SupplierBalanceReadingState,
} from "./erpnext-supplier-balance/supplier-balance.port";
/** RTV-128: offer sales and returns to the Connector again after ERPNext was restored from a backup (operator command). */
export {
  reofferAfterErpRestore,
  type ErpLogEntry,
  type ReofferInput,
  type ReofferReport,
} from "./erpnext-reconciliation/restore-reoffer";
export {
  missingItemsAfterErpRestore,
  type MissingItemsInput,
  type MissingItemsReport,
} from "./erpnext-item-setup/item-setup.restore";
// RTV-133: VAT per product: its switch, and the sales that would follow a change of the VAT setting.
export { isVatLineTreatmentEnabled } from "./erpnext-posting/vat-line-treatment-gate";
export { countWaitingSales, type WaitingSales } from "./erpnext-posting/waiting-sales";
