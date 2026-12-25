/**
 * The worker's `catalog` port (RT-1551; RT-1453 port convention). Other worker modules name catalogue tables only
 * through here.
 */
export { tenantProductsRelationSql } from "./product-sql";
// RTV-133: the VAT category a posting intent keeps for each product.
export { readVatTreatments, type VatTreatments } from "./vat-treatment";
