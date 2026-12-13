/**
 * RT-1551 — the worker's `payer_account` relation as a SQL fragment, for the ERP posting resolution freeze, which
 * reads a credit sale's payer link in the same `INSERT ... SELECT` that writes it (one statement). Settlement owns
 * `payer_account` (module-map.json); every use outside settlement is listed in
 * `apps/api/test/catalog/sales/sql-fragment-inventory.unit.spec.ts`.
 */

/** `payer_account <alias>`: the payer accounts, under the caller's tenant RLS. */
export const payerAccountRelationSql = (alias: string): string => `payer_account ${alias}`;
