/**
 * ManagerOpsModule — RT-1667 (RT-1642 slices b + c): the Manager Ops Ask/Explain route (the sync
 * doctor) and the feature it registers with the AI Gateway. A sibling of `ManagerSalesModule`.
 *
 * The Gateway is `AiModule.withOverrides(...)`: the safe defaults (fail-closed budget, EMPTY route
 * allowlist, disabled provider, kill switch OFF) stay, and only this feature's registration
 * (`AI_FEATURES`) and its evidence builder (`AI_EVIDENCE_BUILDER`, which reads the sync-ops and sale
 * reads in process) are replaced.
 *
 * ENTITLEMENT (expected, not a defect): the production plan catalogue grants no AI feature and RT-1667
 * adds no migration, so in production the route answers `unavailable / not_entitled` (and
 * `feature_disabled_system` while `AI_GATEWAY_ENABLED` is unset) until a later, gated migration grants
 * `ai.manager_ops.ask_explain`.
 */
import { Module } from "@nestjs/common";

import { AuditModule } from "../../audit/audit.module";
import { AuthModule } from "../../auth/auth.module";
import { SyncOpsReadsModule } from "../../sales/sale-sync-ops-reads.module";
import { ConsoleSalesModule } from "../../console-sales/console-sales.module";
import { ContextModule } from "../../context/context.module";
import { ErpnextSyncOpsReadsModule } from "../../erp-sync/erpnext-sync-ops-reads.module";
import { AiModule } from "../ai.module";
import { AI_EVIDENCE_BUILDER, AI_FEATURES } from "../ai.tokens";
import { ManagerSalesScope, NoPlatformAdminGuard } from "../manager-sales/msx.scope";
import { Tier0RouteKit } from "../tier0/route";
import { ManagerOpsController } from "./manager-ops.controller";
import { ManagerOpsEvidenceBuilder } from "./mox.evidence";
import { managerOpsFeature } from "./mox.feature";
import { ManagerOpsOutcomes } from "./mox.outcomes";
import { ManagerOpsScope } from "./mox.scope";

/** One outcome registry shared by the evidence builder (inside the Gateway's module) and the route. */
const outcomes = new ManagerOpsOutcomes();

@Module({
  imports: [
    AuthModule,
    AuditModule,
    ContextModule,
    AiModule.withOverrides({
      imports: [SyncOpsReadsModule, ErpnextSyncOpsReadsModule, ConsoleSalesModule],
      providers: [
        { provide: AI_FEATURES, useValue: [managerOpsFeature] },
        { provide: ManagerOpsOutcomes, useValue: outcomes },
        { provide: AI_EVIDENCE_BUILDER, useClass: ManagerOpsEvidenceBuilder },
      ],
    }),
  ],
  controllers: [ManagerOpsController],
  providers: [ManagerOpsScope, ManagerSalesScope, NoPlatformAdminGuard, Tier0RouteKit, { provide: ManagerOpsOutcomes, useValue: outcomes }],
})
export class ManagerOpsModule {}
