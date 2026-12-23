/**
 * RTV-54 — provides inventory's inverted port `INVENTORY_ERP_STOCK_CHANGES` from the ERPNext stock import's own rows.
 * `@Global()` and imported ONCE, by the composition root (`app.module.ts`): inventory may not import erp-sync (erp-sync
 * imports inventory), so the SQL stays in the module that owns the tables.
 *
 * A row left `finding` names the product but wrote no movement. A row that waits for its batch is not looked for: only a
 * batch product has one, and the trust rule already refuses those. A row whose ERPNext item maps to no product cannot be
 * tied to one (the contract says so).
 */
import { Global, Module } from "@nestjs/common";

import { INVENTORY_ERP_STOCK_CHANGES, type InventoryErpStockChanges } from "../../inventory";

const UNIMPORTED_SQL = `
  SELECT EXISTS (
    SELECT 1 FROM erp_stock_import_rows r
     WHERE r.tenant_id = $1::uuid AND r.store_id = $2::uuid AND r.tenant_product_ref = $3::uuid
       AND r.outcome = 'finding' AND r.creation > $4::timestamptz) AS found`;

const DATED_SQL = `
  SELECT EXISTS (
    SELECT 1 FROM erp_stock_import_rows r
     WHERE r.tenant_id = $1::uuid AND r.effect_id = ANY($2::uuid[]) AND r.posting_date <= $3::date) AS found`;

const inventoryErpStockChanges: InventoryErpStockChanges = {
  async hasUnimported(client, tenantId, storeId, productId, after) {
    const r = await client.query<{ found: boolean }>(UNIMPORTED_SQL, [tenantId, storeId, productId, after]);
    return r.rows[0]?.found === true;
  },
  async anyDatedOnOrBefore(client, tenantId, movementIds, day) {
    if (movementIds.length === 0) return false;
    const r = await client.query<{ found: boolean }>(DATED_SQL, [tenantId, movementIds, day]);
    return r.rows[0]?.found === true;
  },
};

@Global()
@Module({
  providers: [{ provide: INVENTORY_ERP_STOCK_CHANGES, useValue: inventoryErpStockChanges }],
  exports: [INVENTORY_ERP_STOCK_CHANGES],
})
export class InventoryErpStockChangesModule {}
