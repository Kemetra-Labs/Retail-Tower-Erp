/**
 * OfflineSettingsModule — RTV-20: the Console runtime of `pricing/pricing-offline-settings.yaml`.
 *
 * Imports: `AuthModule` (`PG_POOL`, `SessionOnlyAdminGuard`), `ContextModule` (`TenantContextGuard`,
 * `MembershipRepository` for the Store scope), `IdempotencyModule` (`@Idempotent("required")`).
 */
import { Module } from "@nestjs/common";

import { AuthModule } from "../../auth/auth.module";
import { ContextModule } from "../../context/context.module";
import { IdempotencyModule } from "../../idempotency/idempotency.module";
import { OfflineSettingsController } from "./offline-settings.controller";
import { OfflineSettingsService } from "./offline-settings.service";

@Module({
  imports: [AuthModule, ContextModule, IdempotencyModule],
  controllers: [OfflineSettingsController],
  providers: [OfflineSettingsService],
})
export class OfflineSettingsModule {}
