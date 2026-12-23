/**
 * RTV-54 — erp-sync's implementation of inventory's inverted port `INVENTORY_ERP_STOCK_GAPS`
 * (`inventory/inventory-erp-stock-gaps.port.ts`). Reads only the import's own tables, on the caller's client (tenant RLS)
 * with an explicit tenant predicate. A finding is recorded after its row was created in ERPNext, so the range on
 * `recorded_at` (`idx_erp_stock_import_findings_tenant_store_recorded`) loses nothing.
 */
import type { InventoryErpStockGaps } from "../../inventory";

export const inventoryErpStockGaps: InventoryErpStockGaps = {
  async hasRefusedRowSince(client, tenantId, { storeId, productId, after }) {
    const r = await client.query<{ refused: boolean }>(
      `SELECT EXISTS (
         SELECT 1
           FROM erp_stock_import_findings f
           JOIN erp_stock_import_rows w ON w.id = f.row_id AND w.tenant_id = f.tenant_id
          WHERE f.tenant_id = $1::uuid AND f.store_id = $2::uuid AND f.recorded_at > $4::timestamptz
            AND w.creation > $4::timestamptz
            AND (w.tenant_product_ref = $3::uuid
                 OR (w.tenant_product_ref IS NULL
                     AND EXISTS (SELECT 1 FROM erpnext_item_map m
                                  WHERE m.tenant_id = w.tenant_id AND m.tenant_product_id = $3::uuid
                                    AND m.erpnext_item_ref = w.erpnext_item_ref
                                    AND m.state = 'confirmed' AND m.retired_at IS NULL)))
          GROUP BY w.voucher_type, w.voucher_no, w.stock_uom
         HAVING sum(w.actual_qty) <> 0
       ) AS refused`,
      [tenantId, storeId, productId, after],
    );
    return r.rows[0]?.refused === true;
  },
};
