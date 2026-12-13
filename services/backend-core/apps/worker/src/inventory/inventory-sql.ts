/**
 * RT-1551 — the worker's inventory relations as SQL fragments, for the one-statement reads of the ERP sync
 * reconciliation runs (the stock run's on-hand and the tracking-grain batch identities). Inventory owns
 * `stock_movements` and `tracking_identities` (module-map.json); every use outside inventory is listed in
 * `apps/api/test/catalog/sales/sql-fragment-inventory.unit.spec.ts`.
 */

/** `stock_movements <alias>`: the stock ledger, under the caller's tenant RLS. */
export const stockMovementsRelationSql = (alias: string): string => `stock_movements ${alias}`;

/** `tracking_identities <alias>`: the serial and batch identities, under the caller's tenant RLS. */
export const trackingIdentitiesRelationSql = (alias: string): string => `tracking_identities ${alias}`;
