/**
 * ManagerStockController — RTV-64: the runtime of the contract `ai-manager-stock-explain.openapi.yaml`
 * 1.0.0-draft, Manager Stock, explain-only.
 *
 *   POST /api/v1/ai/manager-stock/explain  consoleExplainStock
 *
 * Auth: the HUMAN `cookieAuth` session only (`SessionOnlyAdminGuard`), `TenantContextGuard`, then
 * `RolesGuard` + `@Roles("owner", "tenant_admin", "store_manager")` (default deny 404) and
 * `NoPlatformAdminGuard` (a session platform admin is the same 404). The guards run before request validation.
 *
 * Order: validate (400, a `tenant_id` included) -> kill switch (200 `feature_disabled_system`, before any
 * scope check) -> store scope (non-disclosing 404, RT-1538: refuse, never narrow) -> the Gateway: kill switch
 * again, entitlement, the deterministic match (a refusal ends there, nothing reserved or read), quota
 * reservation, evidence build, render, settle. One request unit is committed on a validated answer only; a
 * refusal or a failure releases it.
 *
 * Idempotency: `@Idempotent("required")`; the key is also the Gateway's reservation key.
 *
 * Audit: exactly ONE `ai.manager_stock.explain` event per 200 `answer`, fire-and-forget. Metadata: the
 * template id, the scope mode and whether a product was named; never an id, a figure, a name or the question
 * text. Nothing here logs them either.
 */
import { Body, Headers, Req } from "@nestjs/common";

import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import type { TenantContextRequest } from "../../context";
import { AiGateway } from "../gateway/ai-gateway.service";
import { runTakingOutcome, Tier0ExplainController, Tier0ExplainRoute, Tier0RouteKit } from "../tier0/route";
import { Tier0CallerScope } from "../tier0/scope";
import { MST_AUDIT_ACTION, MST_FEATURE_ID, MST_ROLES } from "./mst.constants";
import { ManagerStockOutcomes } from "./mst.outcomes";
import type { ManagerStockAnswer } from "./mst.output";
import { ManagerStockExplainRequestSchema, type ManagerStockExplainRequest } from "./mst.request";
import { auditMetadataOf, mapStockResult, type StockExplainBody } from "./mst.response";

@Tier0ExplainController()
export class ManagerStockController {
  constructor(
    private readonly gateway: AiGateway,
    private readonly scope: Tier0CallerScope,
    private readonly outcomes: ManagerStockOutcomes,
    private readonly kit: Tier0RouteKit,
  ) {}

  /** POST — a deterministic, cited, tier-0 answer, a typed refusal, or a typed gateway `unavailable`. */
  // RTV-64: one `expensiveRead` stock read.
  @Tier0ExplainRoute("api/v1/ai/manager-stock/explain", "owner", "tenant_admin", "store_manager")
  async explain(
    @Req() request: TenantContextRequest,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Body(new ZodValidationPipe(ManagerStockExplainRequestSchema)) body: ManagerStockExplainRequest,
  ): Promise<StockExplainBody> {
    const { ctx: session, tenantId } = this.kit.sessionOf(request);
    const disabled = this.kit.killSwitchBody();
    if (disabled !== null) return disabled;
    const { ctx } = await this.scope.assertAllowed(session, tenantId, body.storeIds, MST_ROLES);

    const started = Date.now();
    const correlationId = this.kit.correlationIdOf(request);
    const { result, recorded } = await runTakingOutcome(
      () =>
        this.gateway.run<ManagerStockAnswer>(MST_FEATURE_ID, {
          ctx,
          storeIds: body.storeIds,
          params: { ...body },
          correlationId,
          ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
        }),
      () => this.outcomes.take(correlationId),
    );

    return this.kit.respond(mapStockResult(result, recorded), started, "manager stock", (answer: ManagerStockAnswer) =>
      this.kit.emitAudit(request, {
        tenantId,
        storeId: null,
        action: MST_AUDIT_ACTION,
        component: "manager_stock.audit",
        failureMessage: "ManagerStock: audit enqueue failed",
        metadata: auditMetadataOf(answer, body),
      }),
    );
  }
}
