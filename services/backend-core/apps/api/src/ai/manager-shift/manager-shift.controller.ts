/**
 * ManagerShiftController — RT-1696 (RT-1643 amendment, AI-WS05C S04): the runtime of the contract
 * `ai-manager-shift-explain.openapi.yaml` 1.1.0-draft, Manager Shift & Cash, explain-only.
 *
 *   POST /api/v1/ai/manager-shift/explain  consoleExplainShift
 *
 * Auth: the HUMAN `cookieAuth` session only (`SessionOnlyAdminGuard`), `TenantContextGuard`, then
 * `RolesGuard` + `@Roles("owner", "tenant_admin", "store_manager")` (default deny 404) and
 * `NoPlatformAdminGuard` (a session platform admin is the same 404). The guards run before request
 * validation. Open shifts for a caller the open-shift reads refuse are the refusal
 * `open_shifts_not_available_for_role`, decided by the match before any read.
 *
 * Order: validate (400, a `tenant_id` included) -> kill switch (200 `feature_disabled_system`, before
 * any scope check) -> store scope (non-disclosing 404, RT-1538: refuse, never narrow), the role and
 * the open-shift authority from the session -> the Gateway: kill switch again, entitlement, the
 * deterministic match (a refusal ends there, nothing reserved or read), quota reservation, evidence
 * build, render, settle. One request unit is committed on a validated answer only; a refusal or a
 * failure releases it.
 *
 * Idempotency: `@Idempotent("required")`; the key is also the Gateway's reservation key.
 *
 * Audit: exactly ONE `ai.manager_shift.explain` event per 200 `answer`, fire-and-forget. Metadata: the
 * template id, the number of stores selected, whether a shift and a day were named; never an id, a
 * figure, a name or the question text. Nothing here logs them either.
 */
import { Body, Headers, Req } from "@nestjs/common";

import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import type { TenantContextRequest } from "../../context";
import { ALL_IN_SCOPE } from "../tier0/pack";
import { AiGateway } from "../gateway/ai-gateway.service";
import { runTakingOutcome, Tier0ExplainController, Tier0ExplainRoute, Tier0RouteKit } from "../tier0/route";
import { MSH_AUDIT_ACTION, MSH_FEATURE_ID } from "./msh.constants";
import { ManagerShiftOutcomes } from "./msh.outcomes";
import type { ManagerShiftAnswer } from "./msh.output";
import { ManagerShiftExplainRequestSchema, type ManagerShiftExplainRequest, type MshRunParams } from "./msh.request";
import { mapShiftResult, type ShiftExplainBody } from "./msh.response";
import { ManagerShiftScope } from "./msh.scope";

/** The `ai.manager_shift.explain` metadata: never an id, a figure, a name or the question. */
function auditMetadataOf(answer: ManagerShiftAnswer, body: ManagerShiftExplainRequest): Record<string, unknown> {
  return {
    template_id: answer.templateId,
    scope_mode: body.storeIds.length === 0 ? ALL_IN_SCOPE : "stores",
    store_count: body.storeIds.length,
    shift_named: body.shiftId !== undefined,
    day_named: body.dateRef !== undefined,
  };
}

@Tier0ExplainController()
export class ManagerShiftController {
  constructor(
    private readonly gateway: AiGateway,
    private readonly scope: ManagerShiftScope,
    private readonly outcomes: ManagerShiftOutcomes,
    private readonly kit: Tier0RouteKit,
  ) {}

  /** POST — a deterministic, cited, tier-0 answer, a typed refusal, or a typed gateway `unavailable`. */
  // RT-1643: up to 20 stores, one closes page of 200 each.
  @Tier0ExplainRoute("api/v1/ai/manager-shift/explain", "owner", "tenant_admin", "store_manager")
  async explain(
    @Req() request: TenantContextRequest,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Body(new ZodValidationPipe(ManagerShiftExplainRequestSchema)) body: ManagerShiftExplainRequest,
  ): Promise<ShiftExplainBody> {
    const { ctx, tenantId } = this.kit.sessionOf(request);
    const disabled = this.kit.killSwitchBody();
    if (disabled !== null) return disabled;
    const caller = await this.scope.assertAllowed(ctx, tenantId, body.storeIds);
    const params: MshRunParams = { ...body, callerRole: caller.role, openShiftsAllowed: caller.openShiftsAllowed };

    const started = Date.now();
    const correlationId = this.kit.correlationIdOf(request);
    const run = () =>
      this.gateway.run<ManagerShiftAnswer>(MSH_FEATURE_ID, {
        ctx: caller.ctx,
        storeIds: body.storeIds,
        correlationId,
        params: { ...params },
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      });
    const { result, recorded } = await runTakingOutcome(run, () => this.outcomes.take(correlationId));

    return this.kit.respond(mapShiftResult(result, recorded, body.question), started, "manager shift", (answer: ManagerShiftAnswer) =>
      this.kit.emitAudit(request, {
        tenantId,
        storeId: null,
        action: MSH_AUDIT_ACTION,
        component: "manager_shift.audit",
        failureMessage: "ManagerShift: audit enqueue failed",
        metadata: auditMetadataOf(answer, body),
      }),
    );
  }
}
