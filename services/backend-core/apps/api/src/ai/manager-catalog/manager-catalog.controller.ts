/**
 * ManagerCatalogController — RT-1689 (RT-1644 amendment, AI-WS05C S09): the runtime of the contract
 * `ai-manager-catalog-explain.openapi.yaml` 1.0.0-draft, Manager Catalog Quality, explain-only.
 *
 *   POST /api/v1/ai/manager-catalog/explain  consoleExplainCatalogQuality
 *
 * Auth: the HUMAN `cookieAuth` session only (`SessionOnlyAdminGuard`), `TenantContextGuard`, then
 * `RolesGuard` + `@Roles("owner", "tenant_admin", "store_manager")` (default deny 404) and
 * `NoPlatformAdminGuard` (a session platform admin is the same 404). The guards run before request
 * validation. A source the role may not read (imports and reconciliation for a store_manager) is the
 * refusal `source_not_permitted`, decided by the match before any read.
 *
 * Order: validate (400, a `tenant_id` included) -> kill switch (200 `feature_disabled_system`, before
 * any scope check) -> store scope (non-disclosing 404, RT-1538: refuse, never narrow) and the role
 * from the session -> the Gateway: kill switch again, entitlement, the deterministic match (a refusal
 * ends there, nothing reserved or read), quota reservation, evidence build, render, settle. One request
 * unit is committed on a validated answer only; a refusal or a failure releases it.
 *
 * Idempotency: `@Idempotent("required")`; the key is also the Gateway's reservation key.
 *
 * Audit: exactly ONE `ai.manager_catalog.explain` event per 200 `answer`, fire-and-forget. Metadata:
 * the template id, the scope mode, whether a batch / a run was named; never an id, a figure, an
 * identifier, a name or the question text. Nothing here logs them either.
 */
import { Body, Headers, Req } from "@nestjs/common";

import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import type { TenantContextRequest } from "../../context";
import { AiGateway } from "../gateway/ai-gateway.service";
import { ALL_IN_SCOPE } from "../tier0/pack";
import { Tier0ExplainController, Tier0ExplainRoute, Tier0RouteKit } from "../tier0/route";
import { MCX_AUDIT_ACTION, MCX_FEATURE_ID } from "./mcx.constants";
import { ManagerCatalogOutcomes } from "./mcx.outcomes";
import type { ManagerCatalogAnswer } from "./mcx.output";
import { ManagerCatalogExplainRequestSchema, type ManagerCatalogExplainRequest, type McxRunParams } from "./mcx.request";
import { mapCatalogResult, type CatalogExplainBody, type CatalogMapped } from "./mcx.response";
import { ManagerCatalogScope } from "./mcx.scope";

/** The `ai.manager_catalog.explain` metadata: never an id, a figure, an identifier, a name or the question. */
function auditMetadataOf(answer: ManagerCatalogAnswer, body: ManagerCatalogExplainRequest): Record<string, unknown> {
  return {
    template_id: answer.templateId,
    scope_mode: body.storeIds.length === 0 ? ALL_IN_SCOPE : "stores",
    batch_named: body.batchId !== undefined,
    run_named: body.runId !== undefined,
  };
}

@Tier0ExplainController()
export class ManagerCatalogController {
  constructor(
    private readonly gateway: AiGateway,
    private readonly scope: ManagerCatalogScope,
    private readonly outcomes: ManagerCatalogOutcomes,
    private readonly kit: Tier0RouteKit,
  ) {}

  /** POST — a deterministic, cited, tier-0 answer, a typed refusal, or a typed gateway `unavailable`. */
  // RT-1644: up to 25 import-row pages of 200, or ten reconciliation pages of 500.
  @Tier0ExplainRoute("api/v1/ai/manager-catalog/explain", "owner", "tenant_admin", "store_manager")
  async explain(
    @Req() request: TenantContextRequest,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Body(new ZodValidationPipe(ManagerCatalogExplainRequestSchema)) body: ManagerCatalogExplainRequest,
  ): Promise<CatalogExplainBody> {
    const { ctx, tenantId } = this.kit.sessionOf(request);
    const disabled = this.kit.killSwitchBody();
    if (disabled !== null) return disabled;
    const allowed = await this.scope.assertAllowed(ctx, tenantId, body.storeIds);
    const params: McxRunParams = { ...body, callerRole: allowed.role };

    const started = Date.now();
    const correlationId = this.kit.correlationIdOf(request);
    let recorded: ReturnType<ManagerCatalogOutcomes["take"]> = null;
    let result;
    try {
      result = await this.gateway.run<ManagerCatalogAnswer>(MCX_FEATURE_ID, {
        ctx: allowed.ctx,
        storeIds: body.storeIds,
        correlationId,
        params: { ...params },
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      });
    } finally {
      // Taken whatever happens, so nothing accumulates.
      recorded = this.outcomes.take(correlationId);
    }

    return this.kit.respond(mapCatalogResult(result, recorded, params) as CatalogMapped, started, "manager catalog", (answer: ManagerCatalogAnswer) =>
      this.kit.emitAudit(request, {
        tenantId,
        storeId: null,
        action: MCX_AUDIT_ACTION,
        component: "manager_catalog.audit",
        failureMessage: "ManagerCatalog: audit enqueue failed",
        metadata: auditMetadataOf(answer, body),
      }),
    ) as CatalogExplainBody;
  }
}
