/**
 * ManagerCatalogModule — RT-1689 (RT-1644 amendment, AI-WS05C S09): the Manager Catalog Quality
 * Ask/Explain route and the feature it registers with the AI Gateway. A sibling of
 * `ManagerSalesModule` and `ManagerOpsModule`.
 *
 * The Gateway is `AiModule.withOverrides(...)`: the safe defaults (fail-closed budget, EMPTY route
 * allowlist, disabled provider, kill switch OFF) stay, and only this feature's registration
 * (`AI_FEATURES`) and its evidence builder (`AI_EVIDENCE_BUILDER`, which reads the catalog-quality
 * reads in process) are replaced.
 *
 * ENTITLEMENT (expected, not a defect): the production plan catalogue grants no AI feature and RT-1689
 * adds no migration, so in production the route answers `unavailable / not_entitled` (and
 * `feature_disabled_system` while `AI_GATEWAY_ENABLED` is unset) until a later, gated migration grants
 * `ai.manager_catalog.ask_explain`.
 */
import { Module } from "@nestjs/common";

import { AuditModule } from "../../audit/audit.module";
import { AuthModule } from "../../auth/auth.module";
import { CatalogQualityReadsModule } from "../../catalog/catalog-quality-reads.module";
import { ContextModule } from "../../context/context.module";
import { ProductReconciliationReadsModule } from "../../erp-sync/product-reconciliation-reads.module";
import { AiModule } from "../ai.module";
import { AI_EVIDENCE_BUILDER, AI_FEATURES } from "../ai.tokens";
import { ManagerSalesScope, NoPlatformAdminGuard } from "../manager-sales/msx.scope";
import { Tier0RouteKit } from "../tier0/route";
import { Tier0CallerScope } from "../tier0/scope";
import { ManagerCatalogController } from "./manager-catalog.controller";
import { ManagerCatalogEvidenceBuilder } from "./mcx.evidence";
import { managerCatalogFeature } from "./mcx.feature";
import { ManagerCatalogOutcomes } from "./mcx.outcomes";
import { ManagerCatalogScope } from "./mcx.scope";

/** One outcome registry shared by the evidence builder (inside the Gateway's module) and the route. */
const outcomes = new ManagerCatalogOutcomes();

@Module({
  imports: [
    AuthModule,
    AuditModule,
    ContextModule,
    AiModule.withOverrides({
      imports: [CatalogQualityReadsModule, ProductReconciliationReadsModule],
      providers: [
        { provide: AI_FEATURES, useValue: [managerCatalogFeature] },
        { provide: ManagerCatalogOutcomes, useValue: outcomes },
        { provide: AI_EVIDENCE_BUILDER, useClass: ManagerCatalogEvidenceBuilder },
      ],
    }),
  ],
  controllers: [ManagerCatalogController],
  providers: [ManagerCatalogScope, Tier0CallerScope, ManagerSalesScope, NoPlatformAdminGuard, Tier0RouteKit, { provide: ManagerCatalogOutcomes, useValue: outcomes }],
})
export class ManagerCatalogModule {}
