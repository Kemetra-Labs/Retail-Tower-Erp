/**
 * The worker's `inventory` port (RT-1551; RT-1453 port convention). Other worker modules name inventory tables only
 * through here.
 */
export { stockMovementsRelationSql, trackingIdentitiesRelationSql } from "./inventory-sql";
