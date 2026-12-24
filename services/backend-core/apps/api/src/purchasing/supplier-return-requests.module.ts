/**
 * RTV-46 — provides inventory's inverted port `SUPPLIER_RETURN_REQUESTS` (what a return that waits for approval is, whether it is
 * still possible, and its recording) to every module.
 *
 * `@Global()` and imported ONCE, by the composition root (`app.module.ts`), like `InventoryPurchaseDatesModule`. A test module
 * that boots `InventoryModule` imports this module too.
 */
import { Global, Module } from '@nestjs/common';

import { SUPPLIER_RETURN_REQUESTS } from '../inventory';
import { PurchasingModule } from './purchasing.module';
import { SupplierReturnRequestsService } from './supplier-return-requests.service';

@Global()
@Module({
  imports: [PurchasingModule],
  providers: [{ provide: SUPPLIER_RETURN_REQUESTS, useExisting: SupplierReturnRequestsService }],
  exports: [SUPPLIER_RETURN_REQUESTS],
})
export class SupplierReturnRequestsModule {}
