/**
 * RTV-54 — erp-sync's implementation of inventory's inverted port `INVENTORY_ERP_STOCK_GAPS`
 * (`inventory/inventory-erp-stock-gaps.port.ts`). Reads only the import's own rows, on the caller's client (tenant RLS)
 * with an explicit tenant predicate.
 *
 * Two outcomes wrote no movement although ERPNext's stock changed: `finding` (refused) and `covered` (inside the store's
 * opening snapshot, which is no movement either). A row that waits for its batch belongs to a batch product, which the trust
 * rule refuses earlier.
 */
import type { InventoryErpStockGaps } from "../../inventory";

export const inventoryErpStockGaps: InventoryErpStockGaps = {
  async hasUnrecordedRowSince(client, tenantId, { storeId, productId, after }) {
    const r = await client.query<{ unrecorded: boolean }>(
      `SELECT EXISTS (
         SELECT 1
           FROM erp_stock_import_rows w
          WHERE w.tenant_id = $1::uuid AND w.store_id = $2::uuid AND w.creation > $4::timestamptz
            AND w.outcome IN ('finding', 'covered')
            AND (w.tenant_product_ref = $3::uuid
                 OR (w.tenant_product_ref IS NULL
                     AND EXISTS (SELECT 1 FROM erpnext_item_map m
                                  WHERE m.tenant_id = w.tenant_id AND m.tenant_product_id = $3::uuid
                                    AND m.erpnext_item_ref = w.erpnext_item_ref
                                    AND m.state = 'confirmed' AND m.retired_at IS NULL)))
          GROUP BY w.voucher_type, w.voucher_no, w.stock_uom
         HAVING sum(w.actual_qty) <> 0
       ) AS unrecorded`,
      [tenantId, storeId, productId, after],
    );
    return r.rows[0]?.unrecorded === true;
  },

  async anyPostedOnOrBefore(client, tenantId, rowIds, day) {
    const r = await client.query<{ found: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM erp_stock_import_rows w
                       WHERE w.tenant_id = $1::uuid AND w.id = ANY($2::uuid[])
                         AND (w.posting_date IS NULL OR w.posting_date <= $3::date)) AS found`,
      [tenantId, rowIds, day],
    );
    return r.rows[0]?.found === true;
  },
};
