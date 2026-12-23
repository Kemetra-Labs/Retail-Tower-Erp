/**
 * PosPricingModule — RTV-20 B3: the runtime of `pricing/pos-pricing.yaml`. It serves what is
 * published; it switches no tenant to Pricing.
 *
 * `DeviceRepository` (for `PosDeviceAuthGuard`) is built as in the Offers module: the device on the
 * pre-tenant lookup pool, its tenant's status on the domain pool.
 */
import { Module } from "@nestjs/common";
import type { Pool } from "pg";

import { PosDeviceAuthGuard } from "../../auth";
import { AuthModule } from "../../auth/auth.module";
import { ContextModule } from "../../context/context.module";
import { AUTH_LOOKUP_POOL, PG_POOL } from "../../database";
import { DeviceRepository } from "../../pos-operators";
import { PosPricingCapableGuard } from "./pos-pricing-capable.guard";
import { PosPricingController } from "./pos-pricing.controller";
import { PosPricingService } from "./pos-pricing.service";
import { ProjectionSummaries } from "./projection-summaries";

@Module({
  imports: [AuthModule, ContextModule],
  controllers: [PosPricingController],
  providers: [
    PosPricingService,
    ProjectionSummaries,
    PosPricingCapableGuard,
    {
      provide: DeviceRepository,
      useFactory: (lookupPool: Pool, domainPool: Pool): DeviceRepository => new DeviceRepository(lookupPool, domainPool),
      inject: [AUTH_LOOKUP_POOL, PG_POOL],
    },
    PosDeviceAuthGuard,
  ],
})
export class PosPricingModule {}
