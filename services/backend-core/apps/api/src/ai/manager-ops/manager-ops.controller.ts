/**
 * ManagerOpsController — RT-1667 (RT-1642 slices b + c): the runtime of the contract
 * `ai-manager-ops-explain.openapi.yaml` 1.0.0-draft, the Manager Ops "sync doctor".
 *
 *   POST /api/v1/ai/manager-ops/explain  consoleExplainOps
 *
 * Auth: the HUMAN `cookieAuth` session only (`SessionOnlyAdminGuard`: every bearer is 401, a cookie
 * POST's `Origin` is checked), `TenantContextGuard`, then `RolesGuard` + `@Roles("owner",
 * "tenant_admin")` (the sync-ops reads' roles; a store_manager is the default-deny 404, so the panel is
 * hidden) and `NoPlatformAdminGuard` (a session platform admin is the same 404). The guards run before
 * request validation, so a refused role is a 404 for any input.
 *
 * Order: validate (400, a `tenant_id` included) -> kill switch (200 `feature_disabled_system`, before
 * any scope check) -> role-aware store scope (non-disclosing 404, RT-1538: a `storeId` outside the
 * scope, or `null` without tenant-wide access) -> the Gateway: kill switch again, entitlement, the
 * deterministic match (a refusal ends there, nothing reserved or read), quota reservation, evidence
 * build, render, settle. One request unit is committed on a validated answer only; a refusal or a
 * failure releases it.
 *
 * Idempotency: `@Idempotent("required")`; the key is also the Gateway's reservation key. After a 5xx
 * the client MUST mint a NEW Idempotency-Key.
 *
 * Audit: exactly ONE `ai.manager_ops.explain` event per 200 `answer`, never for a refusal or an
 * `unavailable`; fire-and-forget. Metadata: the template id, the scope mode, whether a sale was named,
 * the first failing boundary; never a sale ref, a figure, a name or the question text.
 *
 * Logging: nothing here logs the question, a name or a figure.
 */
import { Body, Headers, Req } from "@nestjs/common";

import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import type { TenantContextRequest } from "../../context";
import { AiGateway } from "../gateway/ai-gateway.service";
import { Tier0ExplainController, Tier0ExplainRoute, Tier0RouteKit } from "../tier0/route";
import { MOX_AUDIT_ACTION, MOX_FEATURE_ID } from "./mox.constants";
import { ManagerOpsOutcomes } from "./mox.outcomes";
import type { ManagerOpsAnswer } from "./mox.output";
import { ManagerOpsExplainRequestSchema, type ManagerOpsExplainRequest } from "./mox.request";
import { mapOpsResult, type OpsExplainBody } from "./mox.response";
import { ManagerOpsScope } from "./mox.scope";

/** The `ai.manager_ops.explain` metadata: never a sale ref, a figure, a name or the question. */
function auditMetadataOf(answer: ManagerOpsAnswer, body: ManagerOpsExplainRequest): Record<string, unknown> {
  return {
    template_id: answer.templateId,
    scope_mode: body.storeId === null ? "all_in_scope" : "store",
    sale_named: body.saleRef !== undefined,
    first_failing_boundary: answer.diagnosis?.firstFailingBoundary ?? null,
  };
}

@Tier0ExplainController()
export class ManagerOpsController {
  constructor(
    private readonly gateway: AiGateway,
    private readonly scope: ManagerOpsScope,
    private readonly outcomes: ManagerOpsOutcomes,
    private readonly kit: Tier0RouteKit,
  ) {}

  /** POST — a deterministic, cited, tier-0 answer, a typed refusal, or a typed gateway `unavailable`. */
  // RT-1642: up to ten 200-row backlog pages, or the sync-ops summary aggregates.
  @Tier0ExplainRoute("api/v1/ai/manager-ops/explain", "owner", "tenant_admin")
  async explain(
    @Req() request: TenantContextRequest,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Body(new ZodValidationPipe(ManagerOpsExplainRequestSchema)) body: ManagerOpsExplainRequest,
  ): Promise<OpsExplainBody> {
    const { ctx, tenantId } = this.kit.sessionOf(request);
    const disabled = this.kit.killSwitchBody();
    if (disabled !== null) return disabled;
    const effective = await this.scope.assertAllowed(ctx, tenantId, body.storeId);

    const started = Date.now();
    const correlationId = this.kit.correlationIdOf(request);
    let recorded: ReturnType<ManagerOpsOutcomes["take"]> = null;
    let result;
    try {
      result = await this.gateway.run<ManagerOpsAnswer>(MOX_FEATURE_ID, {
        ctx: effective,
        storeIds: body.storeId === null ? [] : [body.storeId],
        correlationId,
        params: { ...body },
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      });
    } finally {
      // Taken whatever happens, so nothing accumulates.
      recorded = this.outcomes.take(correlationId);
    }

    return this.kit.respond(mapOpsResult(result, recorded), started, "manager ops", (answer) =>
      this.kit.emitAudit(request, {
        tenantId,
        storeId: body.storeId,
        action: MOX_AUDIT_ACTION,
        component: "manager_ops.audit",
        failureMessage: "ManagerOps: audit enqueue failed",
        metadata: auditMetadataOf(answer, body),
      }),
    );
  }
}
