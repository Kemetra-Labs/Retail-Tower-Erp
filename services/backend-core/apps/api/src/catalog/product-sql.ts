/**
 * RT-1463 — the `tenant_products` relation as a SQL fragment, for the one-statement reads of another module that join
 * the tenant catalogue (owner decision, RT-1463 comment 18345: the ERP product-reconciliation backlog and the stock
 * import's awaiting-row redrive). The catalog owns `tenant_products` (RT-1453); a module that needs the join composes
 * this instead of naming the table, and `test/catalog/sales/sql-fragment-inventory.unit.spec.ts` lists every use.
 */

/** `tenant_products <alias>`: the tenant catalogue, under the caller's tenant RLS. */
export function tenantProductsRelationSql(alias: string): string {
  return `tenant_products ${alias}`;
}
