/**
 * RT-1551 — the worker's `tenants` relation as a SQL fragment, for the stock-run sweep's eligibility statement, which
 * locks the tenant row (`FOR SHARE OF t`) together with the store and the warehouse map. Tenants owns `tenants`
 * (module-map.json); every use outside tenants is listed in
 * `apps/api/test/catalog/sales/sql-fragment-inventory.unit.spec.ts`.
 */

/** `tenants <alias>`: the tenants, under the caller's GUC. */
export const tenantsRelationSql = (alias: string): string => `tenants ${alias}`;
