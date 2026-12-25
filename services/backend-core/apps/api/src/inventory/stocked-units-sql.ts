/**
 * RTV-147: the units a product is stocked in, as SQL for the item setup reads of `erp-sync`. A product has one stocking
 * unit per store (an exclusion constraint of `stock_movements`), so one row per store is enough; the lookup goes store
 * by store because that is what the index serves.
 */

/** A JSON array of the distinct units, sorted; NULL when no store of `stores` (a uuid[]) has a movement. */
export function stockedUnitsJsonSql(tenant: string, stores: string, product: string): string {
  return `(SELECT jsonb_agg(DISTINCT m.stocking_unit)
             FROM unnest(${stores}) AS st(id)
            CROSS JOIN LATERAL (SELECT stocking_unit FROM stock_movements
                                 WHERE tenant_id = ${tenant} AND store_id = st.id AND tenant_product_ref = ${product}
                                 LIMIT 1) m)`;
}
