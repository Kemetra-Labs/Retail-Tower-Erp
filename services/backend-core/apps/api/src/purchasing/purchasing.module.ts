/**
 * PurchasingModule — RT-1691 (W10 I-10b): suppliers, goods received, supplier invoices and supplier payments
 * (console-purchasing.openapi.yaml, RT-1690;
 * tables of migration 0152).
 *
 * `AuthModule` brings the session guard and `RolesGuard`'s dependencies; `ContextModule` brings `TenantContextGuard`
 * and `MembershipRepository`. The idempotency and console rate-limit interceptors are the app's global ones
 * (`@Idempotent`, `@ConsoleRateLimit`). Stock, catalog, ERP references, stores and the tenant currency come through
 * those modules' root ports (RT-1453), each on this module's transaction client.
 */
import { Module } from "@nestjs/common";

import { AuthModule } from "../auth/auth.module";
import { ContextModule } from "../context/context.module";
import { PurchasingController } from "./purchasing.controller";
import { PurchasingService } from "./purchasing.service";
import { SupplierInvoiceService } from "./supplier-invoices.service";
import { SupplierPaymentService } from "./supplier-payments.service";

@Module({
  imports: [AuthModule, ContextModule],
  controllers: [PurchasingController],
  providers: [PurchasingService, SupplierInvoiceService, SupplierPaymentService],
})
export class PurchasingModule {}
