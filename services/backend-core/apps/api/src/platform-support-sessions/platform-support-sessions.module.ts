/**
 * PlatformSupportSessionsModule — RT-414's support-session surface and
 * RTV-58's support access requests.
 *
 * The enforcement point (`SupportSessionGate`) is not here: it is built from
 * the domain pool by `TenantContextGuard`, `ContextService` and the path-tenant
 * guard on `TenantsController`, so those keep their existing wiring.
 */
import { Logger, Module, type OnModuleInit } from "@nestjs/common";
import type { Pool } from "pg";

import { AuthModule } from "../auth/auth.module";
import { PG_POOL } from "../database";
import { SessionRepository } from "../auth/session.repository";
import { ContextModule } from "../context/context.module";
import { MembershipRepository } from "../context/membership.repository";
import { PlatformSupportAccessController } from "./platform-support-access.controller";
import { PlatformSupportSessionsController } from "./platform-support-sessions.controller";
import { PlatformSupportSessionsService } from "./platform-support-sessions.service";
import { ShopSupportAccessController } from "./shop-support-access.controller";
import { readSupportAccessMode } from "./support-access.mode";
import { SupportAccessService } from "./support-access.service";

@Module({
  imports: [AuthModule, ContextModule],
  controllers: [PlatformSupportSessionsController, PlatformSupportAccessController, ShopSupportAccessController],
  providers: [
    {
      provide: PlatformSupportSessionsService,
      useFactory: (
        pool: Pool,
        sessions: SessionRepository,
        memberships: MembershipRepository,
      ): PlatformSupportSessionsService =>
        new PlatformSupportSessionsService(pool, sessions, memberships),
      inject: [PG_POOL, SessionRepository, MembershipRepository],
    },
    {
      provide: SupportAccessService,
      useFactory: (pool: Pool, memberships: MembershipRepository): SupportAccessService =>
        new SupportAccessService(pool, memberships),
      inject: [PG_POOL, MembershipRepository],
    },
  ],
})
export class PlatformSupportSessionsModule implements OnModuleInit {
  private readonly logger = new Logger(PlatformSupportSessionsModule.name);

  onModuleInit(): void {
    if (readSupportAccessMode().recognised) return;
    this.logger.warn("SUPPORT_ACCESS_MODE is not a supported value; support access stays off");
  }
}
