/**
 * The worker's `sales` port (RT-1551; RT-1453 port convention). Other worker modules import from here,
 * never from the files inside.
 */
export { SALE_REDRIVE_JOB_NAME } from "./sale-redrive.processor";
// RT-1463: the sale half of the sync-failure alert's failure state (moved from the worker `catalog` port).
export { saleFailureCounts, saleFailurePresent, type StoreSaleFailureCount } from "./sale-failure-observation";
export { tillsWithSaleSince } from "./till-recent-sales";
// RT-1551: what the ERP sync half of the sale re-drive sweep (the posting intents) shares with it.
export {
  inRedriveWindowSql,
  SALE_REDRIVE_MAX_DEAD_LETTERS,
  type SaleRedriveWindow,
} from "./sale-redrive.config";
export type { PostingIntentReemitter, ReemittedIntents } from "./sale-redrive.repository";
// RT-1551: the sale-table relations the ERP sync statements compose (listed in the SQL fragment inventory).
export {
  saleLinesRelationSql,
  saleRefundsRelationSql,
  saleResponsibilitiesRelationSql,
  saleReturnsRelationSql,
  salesRelationSql,
  saleVoidsRelationSql,
} from "./posting-sql";
