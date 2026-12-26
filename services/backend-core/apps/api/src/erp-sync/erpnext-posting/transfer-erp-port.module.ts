/**
 * RT-1463 — provides Inventory's inverted port `TRANSFER_ERP_PORT` (the ERP posting adapter) to every module, and
 * RTV-32's `WRITE_OFF_ERP_PORT` with its deploy-proof switch.
 *
 * `@Global()` and imported ONCE, by the composition root (`app.module.ts`), like
 * `PricingStoreLifecycleModule`. `InventoryModule` must not import it: Inventory may not import the ERP
 * posting code (RT-1454 cycle). A test module that mounts `InventoryModule` without `AppModule` imports this
 * module too; without it Nest refuses to boot, which is intended (the binding is not optional).
 */
import { Global, Module } from "@nestjs/common";

import { TRANSFER_ERP_PORT, WRITE_OFF_ERP_PORT } from "../../inventory";
import { writeOffErpAdapter } from "../write-off/write-off-erp.adapter";
import { WRITE_OFF_POSTING, WRITE_OFF_POSTING_DEFAULT } from "../write-off/write-off-posting.settings";
import { transferErpAdapter } from "./transfer-erp.adapter";

@Global()
@Module({
  providers: [
    { provide: TRANSFER_ERP_PORT, useValue: transferErpAdapter },
    { provide: WRITE_OFF_POSTING, useValue: WRITE_OFF_POSTING_DEFAULT },
    { provide: WRITE_OFF_ERP_PORT, useFactory: writeOffErpAdapter, inject: [WRITE_OFF_POSTING] },
  ],
  exports: [TRANSFER_ERP_PORT, WRITE_OFF_ERP_PORT],
})
export class TransferErpPortModule {}
