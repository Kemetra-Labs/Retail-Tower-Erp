/**
 * ManagerSalesController — RT-1539 (W8 P-06): the runtime of the P-05 contract
 * `ai-manager-sales-explain.openapi.yaml` 1.1.0-draft.
 *
 *   POST /api/v1/ai/manager-sales/explain  consoleExplainSales
 *
 * Auth: the `console-sales` chain. The HUMAN `cookieAuth` session only (`SessionOnlyAdminGuard`: every
 * bearer is 401, and a cookie POST's `Origin` is checked, 403 `origin_rejected`), `TenantContextGuard`,
 * then `RolesGuard` + `@Roles("owner", "tenant_admin", "store_manager")` (default deny -> 404) and
 * `NoPlatformAdminGuard` (a session platform admin is the same 404). The guards run before request
 * validation, so a refused role is a 404 for any input.
 *
 * Order (the contract's denial order): validate -> kill switch (200 `feature_disabled_system`, before
 * any scope check, so AI off reveals nothing about stores) -> role-aware store scope (404,
 * `scope_too_large` 400; owner and tenant_admin are not narrowed by the active store) -> the Gateway:
 * kill switch again, entitlement, the deterministic match (resolved once by this route before the
 * Gateway and carried in the run params, RT-1816; a refusal ends there, nothing reserved),
 * quota reservation, evidence build, render, settle. The Gateway never rejects; its result is mapped
 * to `answer | refusal | unavailable`, or the 404 for `not_authorized` / `store_out_of_scope`.
 *
 * Idempotency: `@Idempotent("required")`; the key is also the Gateway's reservation key. After a 5xx
 * the client MUST mint a NEW Idempotency-Key: the failed run's reservation was released, but its key
 * is spent (a same-key retry replays the stored outcome or answers 425/409, never runs again).
 *
 * Audit: exactly ONE `ai.manager_sales.explain` event per 200 `answer`, never for a refusal or an
 * `unavailable`. `@Auditable` fires on every 2xx and cannot skip, so the event is enqueued here, after
 * the answer, through the same enqueuer; it is a fire-and-forget (a failure is logged by class and
 * never changes the response). The metadata is the template id, the scope mode, the store count and
 * the range; never a figure, a store name or the question text. The action is deliberately not in the
 * read-action registry (`audit-action-kinds.ts` is GET-only).
 *
 * Logging: nothing here logs the question, a name or a figure.
 */
import { Body, Headers, Req } from "@nestjs/common";

import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import type { TenantContextRequest } from "../../context";
import { AiGateway } from "../gateway/ai-gateway.service";
import { Tier0ExplainController, Tier0ExplainRoute, Tier0RouteKit } from "../tier0/route";
import { MSX_FEATURE_ID } from "./msx.constants";
import type { ManagerSalesAnswer } from "./msx.output";
import { salesRunParams } from "./msx.params";
import { ManagerSalesExplainRequestSchema, type ManagerSalesExplainRequest } from "./msx.request";
import { mapResult, type ExplainBody } from "./msx.response";
import { ManagerSalesScope } from "./msx.scope";

const MSX_AUDIT_ACTION = "ai.manager_sales.explain";

/** The `ai.manager_sales.explain` metadata: never a figure, a name or the question. */
function auditMetadataOf(answer: ManagerSalesAnswer): Record<string, unknown> {
  return {
    template_id: answer.templateId,
    scope_mode: answer.scope.mode,
    store_count: answer.scope.storeRefs.length,
    from: answer.period.from,
    to: answer.period.to,
  };
}

@Tier0ExplainController()
export class ManagerSalesController {
  constructor(
    private readonly gateway: AiGateway,
    private readonly scope: ManagerSalesScope,
    private readonly kit: Tier0RouteKit,
  ) {}

  /** POST — a deterministic, cited, tier-0 answer, a typed refusal, or a typed gateway `unavailable`. */
  // RT-1526 §7: an aggregate over up to 31 business days of every store in scope (`expensiveRead`).
  @Tier0ExplainRoute("api/v1/ai/manager-sales/explain", "owner", "tenant_admin", "store_manager")
  async explain(
    @Req() request: TenantContextRequest,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Body(new ZodValidationPipe(ManagerSalesExplainRequestSchema)) body: ManagerSalesExplainRequest,
  ): Promise<ExplainBody> {
    const { ctx, tenantId } = this.kit.sessionOf(request);
    // The kill switch comes first (the contract's step 0): with AI off, a caller learns nothing about
    // stores, so the scope 404 never fires. The Gateway checks it again.
    const disabled = this.kit.killSwitchBody();
    if (disabled !== null) return disabled;
    const effective = await this.scope.assertAllowed(ctx, tenantId, body.storeIds);

    const started = Date.now();
    const result = await this.gateway.run<ManagerSalesAnswer>(MSX_FEATURE_ID, {
      ctx: effective,
      storeIds: body.storeIds,
      correlationId: this.kit.correlationIdOf(request),
      // RT-1816: the intent is resolved once, here, and carried to the preflight and the evidence build.
      params: salesRunParams(body),
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    });

    return this.kit.respond(mapResult(result, body.question), started, "manager sales", (answer) =>
      this.kit.emitAudit(request, {
        tenantId,
        storeId: request.context?.storeId ?? null,
        action: MSX_AUDIT_ACTION,
        component: "manager_sales.audit",
        failureMessage: "ManagerSales: audit enqueue failed",
        metadata: auditMetadataOf(answer),
      }),
    );
  }
}
