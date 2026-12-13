/**
 * The worker's `sales` port (RT-1551; RT-1453 port convention). Other worker modules import from here,
 * never from the files inside.
 */
export { SALE_REDRIVE_JOB_NAME } from "./sale-redrive.processor";
// RT-1463: the sale half of the sync-failure alert's failure state (moved from the worker `catalog` port).
export { saleFailureCounts, saleFailurePresent, type StoreSaleFailureCount } from "./sale-failure-observation";
