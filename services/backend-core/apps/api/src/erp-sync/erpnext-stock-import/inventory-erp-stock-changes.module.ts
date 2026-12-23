/**
 * RTV-54 — provides inventory's inverted port `INVENTORY_ERP_STOCK_CHANGES` from the ERPNext stock import's own rows.
 * `@Global()` and imported ONCE, by the composition root (`app.module.ts`): inventory may not import erp-sync (erp-sync
 * imports inventory), so the SQL stays in the module that owns the tables.
 *
 * Two outcomes wrote no movement although ERPNext's stock changed: `finding`, and `covered` (inside the store's anchor,
 * which is no movement either). Most of those rows are recorded before their product is looked up, so they are tied to it
 * through the confirmed item map. A row that waits for its batch is not looked for: only a batch product has one, and the
 * trust rule already refuses those. A row whose item maps to no product cannot be tied to one (the contract says so).
 */
import { Global, Module } from "@nestjs/common";

import { INVENTORY_ERP_STOCK_CHANGES, type InventoryErpStockChanges } from "../../inventory";

const UNIMPORTED_SQL = `
  SELECT EXISTS (
    SELECT 1 FROM erp_stock_import_rows r
     WHERE r.tenant_id = $1::uuid AND r.store_id = $2::uuid AND r.creation > $4::timestamptz
       AND r.outcome IN ('finding', 'covered')
       AND (r.tenant_product_ref = $3::uuid
            OR (r.tenant_product_ref IS NULL AND r.erpnext_item_ref IN (
                  SELECT m.erpnext_item_ref FROM erpnext_item_map m
                   WHERE m.tenant_id = $1::uuid AND m.tenant_product_id = $3::uuid
                     AND m.state = 'confirmed' AND m.retired_at IS NULL)))) AS found`;

/** A row imported before its posting date was kept (0118) has none: its date is unknown, so it is not cleared. */
const DATED_SQL = `
  SELECT EXISTS (
    SELECT 1 FROM erp_stock_import_rows r
     WHERE r.tenant_id = $1::uuid AND r.id = ANY($2::uuid[])
       AND (r.posting_date IS NULL OR r.posting_date <= $3::date)) AS found`;

const inventoryErpStockChanges: InventoryErpStockChanges = {
  async hasUnimported(client, tenantId, storeId, productId, after) {
    const r = await client.query<{ found: boolean }>(UNIMPORTED_SQL, [tenantId, storeId, productId, after]);
    return r.rows[0]?.found === true;
  },
  async anyDatedOnOrBefore(client, tenantId, importRowIds, day) {
    if (importRowIds.length === 0) return false;
    const r = await client.query<{ found: boolean }>(DATED_SQL, [tenantId, importRowIds, day]);
    return r.rows[0]?.found === true;
  },
};

@Global()
@Module({
  providers: [{ provide: INVENTORY_ERP_STOCK_CHANGES, useValue: inventoryErpStockChanges }],
  exports: [INVENTORY_ERP_STOCK_CHANGES],
})
export class InventoryErpStockChangesModule {}
