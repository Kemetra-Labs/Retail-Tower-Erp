/**
 * RTV-33 — provides inventory's inverted port `INVENTORY_OPEN_QUARANTINE` (the tills with an open quarantined sale) to
 * every module.
 *
 * `@Global()` and imported ONCE, by the composition root (`app.module.ts`), like `InventorySalesHistoryModule`. A test
 * module that mounts `InventoryModule` without the app imports this module too.
 */
import { Global, Module } from "@nestjs/common";

import { INVENTORY_OPEN_QUARANTINE } from "../inventory";
import { inventoryOpenQuarantine } from "./quarantine/open-quarantine-devices";

@Global()
@Module({
  providers: [{ provide: INVENTORY_OPEN_QUARANTINE, useValue: inventoryOpenQuarantine }],
  exports: [INVENTORY_OPEN_QUARANTINE],
})
export class InventoryOpenQuarantineModule {}
