/**
 * RT-1551 — the worker's `stores` relation as a SQL fragment, for the stock-run sweep's statements that join the
 * store and lock it (`FOR SHARE OF s`) in the same statement as the warehouse map. Stores owns `stores`
 * (module-map.json); every use outside stores is listed in
 * `apps/api/test/catalog/sales/sql-fragment-inventory.unit.spec.ts`.
 */

/** `stores <alias>`: the tenant's stores, under the caller's tenant RLS. */
export const storesRelationSql = (alias: string): string => `stores ${alias}`;
