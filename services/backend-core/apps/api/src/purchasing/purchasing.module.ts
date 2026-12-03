/**
 * PurchasingModule — RT-1691 (W10 I-10b): suppliers and goods received (console-purchasing.openapi.yaml, RT-1690;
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

@Module({
  imports: [AuthModule, ContextModule],
  controllers: [PurchasingController],
  providers: [PurchasingService],
})
export class PurchasingModule {}
