/**
 * RTV-54 — provides inventory's inverted port `INVENTORY_ERP_STOCK_GAPS` (ERPNext stock rows without a movement
 * here, and posting dates) to every module.
 *
 * `@Global()` and imported ONCE, by the composition root (`app.module.ts`), like `InventorySalesHistoryModule`. A test module
 * that needs the port imports this module too.
 */
import { Global, Module } from "@nestjs/common";

import { INVENTORY_ERP_STOCK_GAPS } from "../inventory";
import { inventoryErpStockGaps } from "./erpnext-stock-import/unrecorded-stock-rows";

@Global()
@Module({
  providers: [{ provide: INVENTORY_ERP_STOCK_GAPS, useValue: inventoryErpStockGaps }],
  exports: [INVENTORY_ERP_STOCK_GAPS],
})
export class InventoryErpStockGapsModule {}
