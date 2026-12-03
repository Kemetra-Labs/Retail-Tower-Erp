/**
 * ConsoleForceActionsModule — RT-1445: the Console open-shifts read, force-close
 * preview and force close (`console-force-actions.openapi.yaml`), over the
 * existing `ShiftForceCloseService` rows and stuck rule.
 *
 * Imports:
 *   - `AuthModule`    — `PG_POOL` (the NOBYPASSRLS domain pool) and the
 *                       session/token repositories `SessionOnlyAdminGuard` uses.
 *   - `ContextModule` — `TenantContextGuard` and `MembershipRepository` (the
 *                       caller's role and store authority).
 *
 * `IdempotencyModule`'s interceptor is the app-wide one (as in
 * `StockLevelsModule`); the audit row is written in the write's transaction, so
 * `AuditModule` is not needed.
 *
 * RT-1696: the service is exported (with the open-shift wire types and the
 * store not-found error) for the Manager Shift Ask/Explain evidence builder,
 * which narrows it to the two open-shift reads; the force close stays out of
 * its reach.
 */
import { Module } from "@nestjs/common";

import { AuthModule } from "../auth/auth.module";
import { ContextModule } from "../context/context.module";
import { ConsoleForceActionsController } from "./console-force-actions.controller";
import { ConsoleForceActionsService } from "./console-force-actions.service";
import { ForceActionAccessGuard } from "./force-action-access.guard";

export { ConsoleForceActionsService, ConsoleStoreNotFoundError } from "./console-force-actions.service";
export type { OpenShiftListBody, OpenShiftsSummaryBody } from "./console-force-actions.projections";

@Module({
  imports: [AuthModule, ContextModule],
  controllers: [ConsoleForceActionsController],
  providers: [ConsoleForceActionsService, ForceActionAccessGuard],
  exports: [ConsoleForceActionsService],
})
export class ConsoleForceActionsModule {}
