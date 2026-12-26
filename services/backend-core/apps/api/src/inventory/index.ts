/**
 * The public surface of `inventory` (RT-1453): the only file other api modules import (besides
 * `inventory.module.ts`). Everything else in this directory is internal. Add an export here when
 * another module needs it; a port that touches the database takes the caller's `PoolClient`.
 * `tools/module-boundaries` enforces this.
 */
export { countBlocksZoneChangeUntil, countOpenCountSessionsOfStore, listOpenCountSessionsOfStore } from "./store-count-sessions";
/**
 * RT-1513: the dispatch of a shipment Transfer was just confirmed by its `posted` ack. Release the receipt legs that were
 * waiting for it (each receipt's work item is created only once its dispatch is confirmed). Runs on the ack's client, in
 * the ack's transaction, with the tenant's feed sequence lock already held.
 */
export { releaseReceiptLegs as releaseTransferReceiptLegs } from "./shipment-transfers/shipment-transfer.posting";
/**
 * RT-1513: the frozen wire bodies of the two transfer ERP legs (posting-feed.yaml 1.17.0-draft). The feed projection
 * rebuilds a leg from its frozen rows with the same functions emission hashed it with, so the offered item always
 * matches its stored `payloadHash`.
 */
export { dispatchBody as transferDispatchBody, receiveBody as transferReceiveBody } from "./shipment-transfers/shipment-transfer.rules";
/**
 * RT-1513: the frozen head and lines of one transfer leg, read by the posting feed projection (catalog) so that it names no
 * inventory table itself.
 */
export { loadTransferLeg } from "./shipment-transfers/shipment-transfer.feed";
/**
 * RT-1517: the legacy instant-transfer legs still `not_posted` (the ERPNext drift they left), read by the operator drift
 * report CLI. Read only, on the caller's client.
 */
export { listLegacyTransferDrift, type LegacyTransferDriftRow } from "./shipment-transfers/legacy-transfer-drift";
/**
 * RT-1516: the raw facts of the delayed-transfer health alert (open Transfer ages, the tenant threshold and the transfer
 * work items not yet confirmed), read by `console-system-status` on its guarded query, under the tenant's RLS.
 */
export {
  readShipmentTransferHealth,
  type HealthQuery,
  type ShipmentTransferHealthRaw,
} from "./shipment-transfers/shipment-transfer.health";
/**
 * RT-1463: the tracked-selling gate (deployment flag AND the tenant's switch in `tenant_inventory_settings`), read by
 * sale capture, the posting feed and the Tracking Profile setter on the caller's client.
 */
export { isTrackedSellingEnabled, readTrackedSellingOn } from "./tracked-selling/tracked-selling-gate";
/** RT-1463: the append-only `sale_line_findings` writer, used by sale capture on its own transaction client. */
export { writeSaleLineFindings } from "./tracking-resolution/sale-line-findings.writer";
/**
 * RT-1463: what the shipment Transfer emission needs from the ERP posting side, as an inverted port. The ERP posting side
 * provides `TRANSFER_ERP_PORT` from a `@Global()` module that only `app.module.ts` imports.
 */
export {
  TRANSFER_ERP_PORT,
  type TransferErpPort,
  type TransferWarehouseRefs,
} from "./shipment-transfers/transfer-erp.port";
/**
 * RT-1597: the W3 ports the W9 redistribution proposals use (RT-1596 §3.1, candidate W1; W3 owns the data, the snapshot,
 * the policy and the transfer command, RT-1595 D-5). Each runs on the caller's client, in the caller's transaction:
 *   - the Available-to-Sell snapshot of every active store, with each store's read time and size limits;
 *   - the quantities on open shipment Transfers per store × product (outbound drafts; inbound draft, approved, in transit);
 *   - the creation of one Draft Transfer, the same logic as the HTTP create, so a caller can make it atomic with its writes.
 */
export {
  TENANT_AVAILABILITY_PLACEHOLDER_LIMITS,
  readTenantAvailabilitySnapshot,
  type TenantAvailabilityLimits,
  type TenantAvailabilitySnapshot,
} from "./availability/tenant-availability.snapshot";
export { countOpenTransfersOfStore, readOpenTransferQuantities } from "./shipment-transfers/open-transfer-quantities";
export { createDraftTransfer } from "./shipment-transfers/shipment-transfer.draft";
/**
 * RT-1597: the tenant's live stores, as an inverted port (Stores imports inventory, so inventory cannot import Stores).
 * Stores provides `INVENTORY_STORE_DIRECTORY` from a `@Global()` module that only `app.module.ts` imports.
 */
export { INVENTORY_STORE_DIRECTORY, type InventoryStoreDirectory } from "./inventory-store-directory.port";
/**
 * RT-1840: the sales history the reorder suggestions read, as an inverted port (sales imports inventory, so inventory
 * cannot import sales). Sales provides `INVENTORY_SALES_HISTORY` from a `@Global()` module that only `app.module.ts`
 * imports.
 */
export {
  INVENTORY_SALES_HISTORY,
  type InventorySalesHistory,
  type SaleLineSince,
  type SaleLinesSinceQuery,
  type StoreDateWindow,
  type WindowUnitsSoldRow,
} from "./inventory-sales-history.port";
/**
 * RTV-33: the tills with an open quarantined sale, read by the Count Cut barrier, as an inverted port (sales imports
 * inventory). Sales provides `INVENTORY_OPEN_QUARANTINE` from a `@Global()` module that only `app.module.ts` imports.
 */
export { INVENTORY_OPEN_QUARANTINE, type InventoryOpenQuarantine } from "./count-open-quarantine.port";
export { INVENTORY_COUNT_SALES, type InventoryCountSales } from "./count-sales.port";
/**
 * RTV-54: the ERPNext stock rows that wrote no movement here, and posting dates, read by the stock trust rule, as an inverted
 * port (erp-sync imports inventory). erp-sync provides `INVENTORY_ERP_STOCK_GAPS` from a `@Global()` module that only `app.module.ts` imports.
 */
export { INVENTORY_ERP_STOCK_GAPS, type InventoryErpStockGaps } from "./inventory-erp-stock-gaps.port";
/**
 * RTV-54: the business dates of purchase documents, read by the stock trust rule, as an inverted port (purchasing imports
 * inventory). Purchasing provides `INVENTORY_PURCHASE_DATES` from a `@Global()` module that only `app.module.ts` imports.
 */
export { INVENTORY_PURCHASE_DATES, type InventoryPurchaseDates } from "./inventory-purchase-dates.port";
export { INVENTORY_ON_ORDER, type InventoryOnOrder } from "./inventory-purchase-dates.port";
export type { CreateTransferInput, TransferCaller } from "./shipment-transfers/shipment-transfer.access";
/**
 * RT-1691 (W10 I-10b): the operational stock effect of a purchase document (goods received in, goods returned to the
 * supplier out), appended on the purchasing module's client in its transaction, and the link of those effects to the
 * document's posting intent.
 */
export {
  appendPurchaseMovements,
  establishedUnitsOfStore,
  linkPurchaseEffects,
} from "./purchase-movements";
/**
 * RTV-46: a return to a supplier waits for a second person in inventory's list of approval requests. Purchasing asks with
 * these, each on its own client and in its own transaction, and provides `SUPPLIER_RETURN_REQUESTS` from a `@Global()` module
 * that only `app.module.ts` imports.
 */
export {
  assertStillReachesStore as assertRequesterReachesStore,
  linesAtPrimary,
  lockRequestGates as lockApprovalRequestGates,
  recordRequest as recordApprovalRequest,
  type RecordedRequest as RecordedApprovalRequest,
} from "./write-off-approvals/approval-request";
export { lockStock as lockRequestedStock } from "./write-off-approvals/write-off-locks";
export { liveRequestIds as liveApprovalRequestIds } from "./write-off-approvals/write-off-request.store";
export {
  SUPPLIER_RETURN_REQUESTS,
  type PreparedReturn,
  type ReturnRefusal,
  type SupplierReturnDetails,
  type SupplierReturnRequests,
} from "./supplier-return-requests.port";
/** RTV-81: the stock switches, their lock and the site time zone check, for the books start date (`books-cutover`). */
export { hasStockOnHand, lockInventorySettingsExclusive, stockEffectSwitches, zonesMatchErpSite } from "./books-start-readiness";
/**
 * RTV-128: the stock effects of a posting follow its operator re-offer after an ERPNext restore (confirmed back to
 * pending), on the caller's client, in the transaction that re-offers the posting.
 */
export { applyPostingSignalToEffects } from "./effect-integration/effect-integration.transitions";
/** RTV-147: the units a product is stocked in, for the item setup feed (`erp-sync`). */
export { stockedUnitsJsonSql } from "./stocked-units-sql";
/** RTV-92: what the opening balances of a business with a books start date need (`books-cutover`). */
export { recomputeCountSession } from "./count-sessions/count-posting-ack";
export { transfersOnTheWayAt, type TransferOnTheWay } from "./shipment-transfers/transfers-on-the-way";

/**
 * RTV-32: the write-off posting emission's inverted port (provided with `TRANSFER_ERP_PORT`), and the frozen body the
 * posting feed offers.
 */
export { WRITE_OFF_ERP_PORT, type WriteOffErpPort } from "./write-off-posting/write-off-erp.port";
export { loadWriteOffPosting, writeOffStillItsOwn, type WriteOffPostingBody } from "./write-off-posting/write-off-posting";
