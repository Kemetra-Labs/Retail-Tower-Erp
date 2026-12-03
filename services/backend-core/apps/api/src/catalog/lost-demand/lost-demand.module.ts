/**
 * LostDemandModule — RT-1695: the lost-demand record (`catalog/lost-demand.yaml`; table `lost_demand_events`, 0151).
 *
 * `AuthModule` brings `PosOperatorAuthGuard` (and its live re-verifier), the session guard and `RolesGuard`'s
 * dependencies; `ContextModule` brings `TenantContextGuard` and `MembershipRepository`. The idempotency, audit and
 * console rate-limit interceptors are the app's global ones (`@Idempotent`, `@Auditable`, `@ConsoleRateLimit`).
 */
import { Module } from "@nestjs/common";

import { AuthModule } from "../../auth/auth.module";
import { ContextModule } from "../../context/context.module";
import { LostDemandController } from "./lost-demand.controller";
import { LostDemandService } from "./lost-demand.service";

@Module({
  imports: [AuthModule, ContextModule],
  controllers: [LostDemandController],
  providers: [LostDemandService],
})
export class LostDemandModule {}
