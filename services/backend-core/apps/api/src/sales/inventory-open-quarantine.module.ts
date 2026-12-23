/**
 * What a Count Session needs from sales, provided to every module: inventory's inverted ports `INVENTORY_OPEN_QUARANTINE`
 * (RTV-33, the tills with an open quarantined sale) and `INVENTORY_COUNT_SALES` (RTV-37, when each sale happened).
 *
 * `@Global()` and imported ONCE, by the composition root (`app.module.ts`), like `InventorySalesHistoryModule`. A test
 * module that mounts `InventoryModule` without the app imports this module too.
 */
import { Global, Module } from "@nestjs/common";

import { INVENTORY_COUNT_SALES, INVENTORY_OPEN_QUARANTINE } from "../inventory";
import { inventoryCountSales } from "./count-sales";
import { inventoryOpenQuarantine } from "./quarantine/open-quarantine-devices";

@Global()
@Module({
  providers: [
    { provide: INVENTORY_OPEN_QUARANTINE, useValue: inventoryOpenQuarantine },
    { provide: INVENTORY_COUNT_SALES, useValue: inventoryCountSales },
  ],
  exports: [INVENTORY_OPEN_QUARANTINE, INVENTORY_COUNT_SALES],
})
export class InventoryOpenQuarantineModule {}
