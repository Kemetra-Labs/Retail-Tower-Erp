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

/** item-setup-feed.yaml `Identifiers`: the most that one product may have. */
export const MAX_IDENTIFIERS = 200;

/**
 * RTV-147: the active barcodes and SKUs of `alias`, a `tenant_products` row, as a JSON array in the wire shape and in a
 * fixed order: the tenant-wide ones first, and at most one more than `MAX_IDENTIFIERS`, so that the caller sees that there are too many.
 */
export function productIdentifiersJsonSql(alias: string): string {
  return `(SELECT COALESCE(jsonb_agg(jsonb_build_object('type', i.type, 'value', i.value, 'tenantWide', i.tenant_wide)
                                     ORDER BY i.tenant_wide DESC, i.type, i.value COLLATE "C"), '[]'::jsonb)
             FROM (SELECT a.identifier_type AS type, a.value, bool_or(a.store_id IS NULL) AS tenant_wide
                     FROM product_aliases a
                    WHERE a.tenant_id = ${alias}.tenant_id AND a.product_id = ${alias}.id AND a.retired_at IS NULL
                      AND a.identifier_type IN ('barcode', 'sku')
                    GROUP BY a.identifier_type, a.value
                    ORDER BY tenant_wide DESC, type, a.value COLLATE "C"
                    LIMIT ${MAX_IDENTIFIERS + 1}) i)`;
}
