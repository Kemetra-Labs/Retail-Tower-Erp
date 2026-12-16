/**
 * LostDemandModule — RT-1695: the lost-demand record (`catalog/lost-demand.yaml`; table `lost_demand_events`, 0151).
 *
 * `AuthModule` brings `PosOperatorAuthGuard` (and its live re-verifier, the envelope path of the RT-1844 composite), the session guard and `RolesGuard`'s
 * dependencies; `ContextModule` brings `TenantContextGuard` and `MembershipRepository`. The idempotency, audit and
 * console rate-limit interceptors are the app's global ones (`@Idempotent`, `@Auditable`, `@ConsoleRateLimit`).
 */
import { Module } from "@nestjs/common";
import type { Pool } from "pg";

import { PosDeviceAuthGuard, PosWriteRateLimitGuard } from "../../auth";
import { AuthModule } from "../../auth/auth.module";
import { ContextModule } from "../../context/context.module";
import { AUTH_LOOKUP_POOL, PG_POOL } from "../../database";
import {
  CashierEligibilityRepository,
  OPERATOR_ATTRIBUTION_VERIFIER,
  PgOperatorAttributionVerifier,
  type OperatorAttributionVerifier,
} from "../../pos-cashier-admissions";
import { DeviceRepository } from "../../pos-operators";
import { LostDemandCaptureAuthGuard } from "./lost-demand-capture-auth.guard";
import { LostDemandController } from "./lost-demand.controller";
import { LostDemandService } from "./lost-demand.service";

@Module({
  imports: [AuthModule, ContextModule],
  controllers: [LostDemandController],
  providers: [
    LostDemandService,
    // RT-1844: the capture route's device path, wired as captureSale's (SalesModule): PosDeviceAuthGuard over
    // DeviceRepository (AUTH_LOOKUP_POOL), and the cashier attribution verifier on PG_POOL under the device's
    // tenant (RLS). The composite is class-referenced on the route, so reflection-instantiated from these tokens.
    {
      provide: DeviceRepository,
      useFactory: (lookupPool: Pool, domainPool: Pool): DeviceRepository => new DeviceRepository(lookupPool, domainPool),
      inject: [AUTH_LOOKUP_POOL, PG_POOL],
    },
    PosDeviceAuthGuard,
    {
      provide: OPERATOR_ATTRIBUTION_VERIFIER,
      useFactory: (pool: Pool, lookupPool: Pool): OperatorAttributionVerifier =>
        new PgOperatorAttributionVerifier(pool, new CashierEligibilityRepository(lookupPool)),
      inject: [PG_POOL, AUTH_LOOKUP_POOL],
    },
    LostDemandCaptureAuthGuard,
    // RT-1844: the per-device write limit on the capture (RateLimiter and the reverifier come from AuthModule).
    PosWriteRateLimitGuard,
  ],
})
export class LostDemandModule {}
