/**
 * ShiftClosesModule — RT-383: the admin read of recorded RT-17 shift closes
 * (`shift-closes.openapi.yaml`) for Admin-Console RT-18. Read only.
 *
 * Imports:
 *   - `AuthModule`    — `PG_POOL` + the session/token repositories the
 *                       session-only `SessionOnlyAdminGuard` uses.
 *   - `ContextModule` — `TenantContextGuard` (publishes `request.context`) and
 *                       `MembershipRepository` (the caller's role → store scope).
 *   - `AuditModule`   — the global `AuditEmitterInterceptor` the `@Auditable`
 *                       decorators trigger.
 *
 * RT-1696: the read service is exported (with its wire types and not-found
 * errors) for the Manager Shift Ask/Explain evidence builder, which calls it
 * in process with the caller's own session; the AI side narrows it to `list`
 * and `get`.
 */
import { Module } from "@nestjs/common";

import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { ContextModule } from "../context/context.module";
import { ShiftClosesController } from "./shift-closes.controller";
import { ShiftClosesReadService } from "./shift-closes.service";

export { ShiftClosesReadService, ShiftCloseNotFoundError, StoreNotInScopeError, type ShiftCloseListFilters } from "./shift-closes.service";
export type { ShiftCloseDetail, ShiftClosePage, ShiftCloseSummary } from "./shift-closes.projections";

@Module({
  imports: [AuthModule, AuditModule, ContextModule],
  controllers: [ShiftClosesController],
  providers: [ShiftClosesReadService],
  exports: [ShiftClosesReadService],
})
export class ShiftClosesModule {}
