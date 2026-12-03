/**
 * ManagerShiftModule — RT-1696 (RT-1643 amendment, AI-WS05C S04): the Manager Shift & Cash
 * Ask/Explain route and the feature it registers with the AI Gateway. A sibling of
 * `ManagerSalesModule`, `ManagerOpsModule` and `ManagerCatalogModule`.
 *
 * The Gateway is `AiModule.withOverrides(...)`: the safe defaults (fail-closed budget, EMPTY route
 * allowlist, disabled provider, kill switch OFF) stay, and only this feature's registration
 * (`AI_FEATURES`) and its evidence builder (`AI_EVIDENCE_BUILDER`, which reads the shift-close and
 * open-shift reads in process) are replaced.
 *
 * ENTITLEMENT (expected, not a defect): the production plan catalogue grants no AI feature and RT-1696
 * adds no migration, so in production the route answers `unavailable / not_entitled` (and
 * `feature_disabled_system` while `AI_GATEWAY_ENABLED` is unset) until a later, gated migration grants
 * `ai.manager_shift.ask_explain`.
 */
import { Module } from "@nestjs/common";

import { AuditModule } from "../../audit/audit.module";
import { AuthModule } from "../../auth/auth.module";
import { ConsoleForceActionsModule } from "../../console-force-actions/console-force-actions.module";
import { ContextModule } from "../../context/context.module";
import { ShiftClosesModule } from "../../shift-closes/shift-closes.module";
import { AiModule } from "../ai.module";
import { AI_EVIDENCE_BUILDER, AI_FEATURES } from "../ai.tokens";
import { ManagerSalesScope, NoPlatformAdminGuard } from "../manager-sales/msx.scope";
import { Tier0RouteKit } from "../tier0/route";
import { Tier0CallerScope } from "../tier0/scope";
import { ManagerShiftController } from "./manager-shift.controller";
import { MshStoreDays } from "./msh.days";
import { ManagerShiftEvidenceBuilder } from "./msh.evidence";
import { managerShiftFeature } from "./msh.feature";
import { ManagerShiftOutcomes } from "./msh.outcomes";
import { ManagerShiftScope } from "./msh.scope";

/** One outcome registry shared by the evidence builder (inside the Gateway's module) and the route. */
const outcomes = new ManagerShiftOutcomes();

@Module({
  imports: [
    AuthModule,
    AuditModule,
    ContextModule,
    AiModule.withOverrides({
      imports: [ShiftClosesModule, ConsoleForceActionsModule],
      providers: [
        { provide: AI_FEATURES, useValue: [managerShiftFeature] },
        { provide: ManagerShiftOutcomes, useValue: outcomes },
        MshStoreDays,
        { provide: AI_EVIDENCE_BUILDER, useClass: ManagerShiftEvidenceBuilder },
      ],
    }),
  ],
  controllers: [ManagerShiftController],
  providers: [ManagerShiftScope, Tier0CallerScope, ManagerSalesScope, NoPlatformAdminGuard, Tier0RouteKit, { provide: ManagerShiftOutcomes, useValue: outcomes }],
})
export class ManagerShiftModule {}
