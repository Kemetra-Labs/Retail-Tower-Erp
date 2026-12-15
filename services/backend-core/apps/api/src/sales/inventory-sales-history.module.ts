/**
 * RT-1840 — provides inventory's inverted port `INVENTORY_SALES_HISTORY` (the net units sold over a window of business
 * dates) to every module.
 *
 * `@Global()` and imported ONCE, by the composition root (`app.module.ts`), like `InventoryStoreDirectoryModule`.
 * Inventory may not import sales (sales already imports inventory, RT-1454), so inventory declares the port and sales
 * answers it here; the sales SQL never leaves this module. A test module that needs the port imports this module too.
 */
import { Global, Module } from "@nestjs/common";

import { INVENTORY_SALES_HISTORY } from "../inventory";
import { inventorySalesHistory } from "./units-sold-in-windows";

@Global()
@Module({
  providers: [{ provide: INVENTORY_SALES_HISTORY, useValue: inventorySalesHistory }],
  exports: [INVENTORY_SALES_HISTORY],
})
export class InventorySalesHistoryModule {}
