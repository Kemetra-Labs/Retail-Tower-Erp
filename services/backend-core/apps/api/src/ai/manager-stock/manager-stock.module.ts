/**
 * ManagerStockModule — RTV-64: the Manager Stock Ask/Explain route and the feature it registers with the AI
 * Gateway. A sibling of `ManagerSalesModule`, `ManagerOpsModule`, `ManagerCatalogModule` and
 * `ManagerShiftModule`.
 *
 * The Gateway is `AiModule.withOverrides(...)`: the safe defaults (fail-closed budget, EMPTY route allowlist,
 * disabled provider, kill switch OFF) stay, and only this feature's registration (`AI_FEATURES`) and its
 * evidence builder (`AI_EVIDENCE_BUILDER`, which reads the stock reads in process) are replaced.
 *
 * ENTITLEMENT (expected, not a defect): no plan version grants this feature and RTV-64 adds no migration, so
 * in production the route answers `unavailable / not_entitled` (and `feature_disabled_system` while
 * `AI_GATEWAY_ENABLED` is unset) until a later, gated migration publishes a plan with it.
 */
import { Module } from "@nestjs/common";

import { AuditModule } from "../../audit/audit.module";
import { AuthModule } from "../../auth/auth.module";
import { ContextModule } from "../../context/context.module";
import { StockAnswerReadsModule } from "../../inventory/stock-answer-reads.module";
import { AiModule } from "../ai.module";
import { AI_EVIDENCE_BUILDER, AI_FEATURES } from "../ai.tokens";
import { ManagerSalesScope, NoPlatformAdminGuard } from "../manager-sales/msx.scope";
import { Tier0RouteKit } from "../tier0/route";
import { Tier0CallerScope } from "../tier0/scope";
import { ManagerStockController } from "./manager-stock.controller";
import { ManagerStockEvidenceBuilder } from "./mst.evidence";
import { managerStockFeature } from "./mst.feature";
import { ManagerStockOutcomes } from "./mst.outcomes";

/** One outcome registry shared by the evidence builder (inside the Gateway's module) and the route. */
const outcomes = new ManagerStockOutcomes();

@Module({
  imports: [
    AuthModule,
    AuditModule,
    ContextModule,
    AiModule.withOverrides({
      imports: [StockAnswerReadsModule],
      providers: [
        { provide: AI_FEATURES, useValue: [managerStockFeature] },
        { provide: ManagerStockOutcomes, useValue: outcomes },
        { provide: AI_EVIDENCE_BUILDER, useClass: ManagerStockEvidenceBuilder },
      ],
    }),
  ],
  controllers: [ManagerStockController],
  providers: [Tier0CallerScope, ManagerSalesScope, NoPlatformAdminGuard, Tier0RouteKit, { provide: ManagerStockOutcomes, useValue: outcomes }],
})
export class ManagerStockModule {}
