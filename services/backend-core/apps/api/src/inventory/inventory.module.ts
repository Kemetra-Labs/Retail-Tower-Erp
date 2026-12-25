/**
 * InventoryModule — 009-SETUP (T002 skeleton).
 *
 * Scaffolds the Inventory source-of-truth domain that 009 introduces (an
 * append-only `stock_movements` ledger + a derived, compute-on-read on-hand
 * balance). This slice creates an EMPTY module only — no controller, no
 * service, no routes. Subsequent slices fill it in incrementally:
 *   - 009-CONTRACT  ([GATED]) — the OpenAPI inventory contract.
 *   - 009-SCHEMA    ([GATED]) — the 0014_inventory migration + Drizzle schema.
 *   - 009-US1-ONHAND 🎯 MVP   — adds inventory.controller.ts +
 *                               inventory.service.ts and the first on-hand
 *                               read + movement-list routes.
 *
 * NOTE on root wiring:
 *   Unlike the 008-SETUP precedent (which deferred app-level registration to
 *   its first route slice), 009-SETUP registers this module in
 *   `apps/api/src/app.module.ts` now. The slice's `allowed_files` includes
 *   app.module.ts by design (review finding F-01): an empty module exposes no
 *   routes, so early registration is behaviourally inert, but it means the
 *   US1 slice never has to touch the root wiring (avoiding a later
 *   allowed-files stop). The module stays bare until 009-US1-ONHAND adds the
 *   first controller + service.
 */
import { Logger, Module } from "@nestjs/common";

import type { Pool } from "pg";

import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { AUTH_LOOKUP_POOL, PG_POOL } from "../database";
import { PosDeviceAuthGuard } from "../auth/pos-device-auth.guard";
import { RolesGuard } from "../auth/roles.guard";
import { ContextModule } from "../context/context.module";
import { IdempotencyModule } from "../idempotency/idempotency.module";
import { DeviceRepository } from "../pos-operators/device.repository";
import { CountLateCompensationService } from "./count-sessions/late-compensation.service";
import { CountSessionsController } from "./count-sessions/count-sessions.controller";
import { CountSessionsSettingController } from "./count-sessions/count-sessions-setting.controller";
import { CountSessionsSettingService } from "./count-sessions/count-sessions-setting.service";
import { CountSessionsService } from "./count-sessions/count-sessions.service";
import { InventoryController } from "./inventory.controller";
import { InventoryService } from "./inventory.service";
import { InventoryPositionEventsController } from "./position-events/position-events.controller";
import { InventoryPositionEventsService } from "./position-events/position-events.service";
import { ShipmentTransferActivationService } from "./shipment-transfers/shipment-transfer-activation.service";
import { ShipmentTransfersController } from "./shipment-transfers/shipment-transfers.controller";
import { ShipmentTransfersSettingController } from "./shipment-transfers/shipment-transfers-setting.controller";
import { ShipmentTransfersService } from "./shipment-transfers/shipment-transfers.service";
import { IdentityExpiryService } from "./safety/identity-expiry.service";
import { InventoryRecallsService } from "./safety/inventory-recalls.service";
import {
  REDISTRIBUTION_ALLOWLIST,
  resolveRedistributionAllowlist,
  type RedistributionAllowlist,
} from "./redistribution-proposals/redistribution-allowlist.config";
import { RedistributionPhaseGuard } from "./redistribution-proposals/redistribution-phase.guard";
import { RedistributionProposalsController } from "./redistribution-proposals/redistribution-proposals.controller";
import { RedistributionProposalsService } from "./redistribution-proposals/redistribution-proposals.service";
import { PosAvailabilityController } from "./availability/pos-availability.controller";
import { PosAvailabilityService } from "./availability/pos-availability.service";
import { InventorySafetyFeedController } from "./safety/inventory-safety-feed.controller";
import { InventorySafetyFeedService } from "./safety/inventory-safety-feed.service";
import { InventorySafetyController } from "./safety/inventory-safety.controller";
import { SafetyFindingsService } from "./safety/safety-findings.service";
import { SafetyTtlService } from "./safety/safety-ttl.service";
import { TrackingHoldsService } from "./safety/tracking-holds.service";
import { SafetyHistoryService } from "./safety/safety-history.service";
import { SaleLineFindingsController } from "./safety/sale-line-findings.controller";
import { SaleLineFindingsService } from "./safety/sale-line-findings.service";
import { TrackedSellingSettingController } from "./tracked-selling/tracked-selling-setting.controller";
import { TrackedSellingPreconditions } from "./tracked-selling/tracked-selling-preconditions";
import { TrackedSellingSettingService } from "./tracked-selling/tracked-selling-setting.service";
import { TrackingIdentitiesController } from "./tracking-identities.controller";
import { TrackingResolutionController } from "./tracking-resolution/tracking-resolution.controller";
import { TrackingResolutionService } from "./tracking-resolution/tracking-resolution.service";
import { TrackingIdentityReadsService } from "./tracking-identity-reads.service";
import { ApprovalRequestReads } from "./write-off-approvals/approval-request-reads";
import { ShortCloseRequestsService } from "./write-off-approvals/short-close-requests.service";
import { WriteOffApprovalsController } from "./write-off-approvals/write-off-approvals.controller";
import { WriteOffLimitSettingService } from "./write-off-approvals/write-off-limit-setting.service";
import { WriteOffRequestsService } from "./write-off-approvals/write-off-requests.service";
import { WriteOffBatchesController } from "./write-off-batches/write-off-batches.controller";
import { WriteOffBatchesService } from "./write-off-batches/write-off-batches.service";

/**
 * RT-1600: the redistribution allowlists, read once from the process environment
 * (`REDISTRIBUTION_SHADOW_TENANT_ALLOWLIST`, `REDISTRIBUTION_LIVE_TENANT_ALLOWLIST`).
 */
function bindRedistributionAllowlist(): RedistributionAllowlist {
  const allowlist = resolveRedistributionAllowlist(process.env);
  if (allowlist.ignoredCount > 0) {
    // Only the count: the entries themselves are not logged.
    new Logger("InventoryModule").warn(
      `redistribution allowlists: ${allowlist.ignoredCount} entry(ies) not a tenant UUID, ignored`,
    );
  }
  return allowlist;
}

/**
 * InventoryModule — populated by 009-US1-ONHAND (T033).
 *
 * Imports (mirror ReconciliationModule):
 *   - AuthModule    — provides PG_POOL (shared pool) + DashboardAuthGuard.
 *   - ContextModule — provides TenantContextGuard (publishes request.context).
 *
 * No AuditModule yet — the US1 READ routes are not audited; the US2 write
 * routes (createStockMovement etc.) will add it. Store-scoped routes use
 * inline object-level store authz, not @Roles. RT-448: the tenant-wide
 * tracking-identity read (`TrackingIdentitiesController`) uses `RolesGuard`
 * (a plain class provider; MembershipRepository reachable via ContextModule).
 */
@Module({
  // IdempotencyModule (009-US3): registers the global IdempotencyInterceptor
  // that honors @Idempotent("required") on the createStockMovement POST route —
  // manual replay returns the same movement, a divergent body under the same
  // key 409s. Reuses the existing 001/005 primitive; no new machinery.
  // AuditModule (RT-449 PR 2): the device feed's `@Auditable` read rows.
  imports: [AuthModule, ContextModule, IdempotencyModule, AuditModule],
  // RT-435: status moves, relocations and the return landing policy
  // (RolesGuard; the service reads the caller's role for sensitive moves).
  // RT-449: tracking holds, recall and identity expiry correction
  // (tenant-level, RolesGuard; each command steps the Safety Revision).
  // RT-449 PR 2: the Safety TTL and the safety findings (cookieAuth), and the
  // POS inventory safety feed (device bearer, as the catalogue read-down).
  controllers: [
    InventoryController,
    TrackingIdentitiesController,
    InventoryPositionEventsController,
    InventorySafetyController,
    InventorySafetyFeedController,
    // RT-1577: the POS store-availability snapshot (device bearer, as the catalogue read-down).
    PosAvailabilityController,
    // RT-451 S2: the tenant's tracked-selling switch (cookieAuth, RolesGuard;
    // behind the deployment gate POS_TRACKED_SELLING_ENABLED).
    TrackedSellingSettingController,
    // RT-451 S3: the recorded sale-line findings (cookieAuth, RolesGuard).
    SaleLineFindingsController,
    // RT-451 S5: the Tracking Resolution queue and the owner-only bind
    // (cookieAuth, RolesGuard; not gated by the tracked-selling switch, OD-T4).
    TrackingResolutionController,
    // RT-1420: the Count Session domain (cookieAuth, RolesGuard; dark until the
    // tenant's count_sessions_enabled is on).
    CountSessionsController,
    CountSessionsSettingController,
    // RT-1513: the shipment Transfer lifecycle (cookieAuth, RolesGuard; dark until the tenant's
    // shipment_transfers_enabled is on).
    ShipmentTransfersController,
    ShipmentTransfersSettingController,
    // RT-1600: the W9 redistribution proposals (cookieAuth, RolesGuard; dark behind the shadow / live allowlists).
    RedistributionProposalsController,
    // RTV-28: write-off requests and the tenant's write-off limit (browser session only, RolesGuard).
    WriteOffApprovalsController,
    // RTV-71: the batches of one store that a write-off can name (browser session only, RolesGuard).
    WriteOffBatchesController,
  ],
  providers: [
    InventoryService,
    InventoryPositionEventsService,
    TrackingHoldsService,
    InventoryRecallsService,
    IdentityExpiryService,
    SafetyTtlService,
    SafetyFindingsService,
    InventorySafetyFeedService,
    PosAvailabilityService,
    // RT-1081: the tracking Console reads (hold, recall and correction
    // history; one identity and its positions).
    SafetyHistoryService,
    TrackingIdentityReadsService,
    SaleLineFindingsService,
    TrackingResolutionService,
    TrackedSellingSettingService,
    TrackedSellingPreconditions,
    CountSessionsService,
    CountLateCompensationService,
    CountSessionsSettingService,
    WriteOffRequestsService,
    ShortCloseRequestsService,
    ApprovalRequestReads,
    WriteOffLimitSettingService,
    WriteOffBatchesService,
    // RT-1513: the shipment Transfer service and its activation switch (the switch has no HTTP surface yet, RT-1517).
    ShipmentTransfersService,
    ShipmentTransferActivationService,
    // RT-1600: the redistribution proposal runtime and its dark-launch gate.
    RedistributionProposalsService,
    RedistributionPhaseGuard,
    { provide: REDISTRIBUTION_ALLOWLIST, useFactory: bindRedistributionAllowlist },
    RolesGuard,
    // The feed's PosDeviceAuthGuard resolves (tenant, store) from the device
    // row: the device on the pre-tenant lookup pool, its tenant's status on
    // the domain pool (ReadDownModule's provider shape).
    {
      provide: DeviceRepository,
      useFactory: (lookupPool: Pool, domainPool: Pool): DeviceRepository =>
        new DeviceRepository(lookupPool, domainPool),
      inject: [AUTH_LOOKUP_POOL, PG_POOL],
    },
    PosDeviceAuthGuard,
  ],
  exports: [InventoryService],
})
export class InventoryModule {}
