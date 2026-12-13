/**
 * The worker's `catalog` port (RT-1525; RT-1453 port convention). Other worker modules read catalog
 * tables (sales) through here, never with their own SQL.
 */
export { saleFailureCounts, saleFailurePresent, type StoreSaleFailureCount } from "./sync-failure-observation";
