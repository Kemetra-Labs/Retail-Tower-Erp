/**
 * RT-1694 — provides erp-provisioning's inverted port `TENANT_VAT_SOURCE` (this module's adapter) to every module.
 *
 * `@Global()` and imported ONCE, by the composition root (`app.module.ts`), as `PricingStoreLifecycleModule` is.
 * `ErpProvisioningModule` must not import it: this module reads erp-provisioning's port (RT-1454 cycle). A test
 * module that mounts `ErpProvisioningModule` without `AppModule` imports this module too; without it Nest refuses
 * to boot, which is intended (the binding is not optional).
 */
import { Global, Module } from "@nestjs/common";

import { TENANT_VAT_SOURCE } from "../erp-provisioning";
import { TenantVatSourceAdapter } from "./vat-setting.repository";

@Global()
@Module({
  providers: [TenantVatSourceAdapter, { provide: TENANT_VAT_SOURCE, useExisting: TenantVatSourceAdapter }],
  exports: [TENANT_VAT_SOURCE],
})
export class TenantVatSourceModule {}
