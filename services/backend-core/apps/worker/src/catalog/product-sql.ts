/**
 * RT-1551 — the worker's `tenant_products` relation as a SQL fragment, for the one-statement reads of the ERP sync
 * reconciliation runs that join the tenant catalogue (the API's `catalog/product-sql.ts`, owner decision RT-1463
 * comment 18345; the worker cannot import `apps/api`). The catalog owns `tenant_products` (module-map.json); every
 * use outside the catalog is listed in `apps/api/test/catalog/sales/sql-fragment-inventory.unit.spec.ts`.
 */

/** `tenant_products <alias>`: the tenant catalogue, under the caller's tenant RLS. */
export const tenantProductsRelationSql = (alias: string): string => `tenant_products ${alias}`;
