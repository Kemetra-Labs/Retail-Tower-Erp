/**
 * TenantVatSettingModule — RT-1694 slice 2: the tenant "VAT registered" switch (`tenant-vat-setting.openapi.yaml`
 * 1.0.0-draft) on the 0156 schema.
 *
 * Imports:
 *   - `AuthModule`    — `PG_POOL` and the session repositories of `SessionOnlyAdminGuard`.
 *   - `ContextModule` — `TenantContextGuard` and `MembershipRepository` (the owner gate).
 *   - `AuditModule`   — the `AuditEmitterInterceptor` the read decorators use.
 */
import { Module } from "@nestjs/common";

import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { ContextModule } from "../context/context.module";
import { VatSettingOwnerGuard } from "./vat-setting-owner.guard";
import { TenantVatSettingController } from "./vat-setting.controller";
import { TenantVatSettingService } from "./vat-setting.service";

@Module({
  imports: [AuthModule, AuditModule, ContextModule],
  controllers: [TenantVatSettingController],
  providers: [TenantVatSettingService, VatSettingOwnerGuard],
})
export class TenantVatSettingModule {}
