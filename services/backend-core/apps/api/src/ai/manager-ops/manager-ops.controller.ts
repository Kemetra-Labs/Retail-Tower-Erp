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
import { randomUUID } from "node:crypto";

import {
  Body,
  Controller,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Optional,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import type { Logger } from "@data-pulse-2/shared";

import { AUDIT_JOB_ENQUEUER, type AuditJobEnqueuer } from "../../audit";
import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../../auth";
import { ROOT_LOGGER } from "../../common/logging.interceptor";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../../console-rate-limit";
import { TenantContextGuard, type TenantContextRequest } from "../../context";
import { Idempotent } from "../../idempotency";
import { AI_GATEWAY_RUNTIME } from "../ai.tokens";
import { AiGateway } from "../gateway/ai-gateway.service";
import type { AiGatewayRuntime } from "../gateway/ai-gateway.types";
import { NOT_FOUND_BODY, NoPlatformAdminGuard } from "../manager-sales/msx.scope";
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

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard)
export class ManagerOpsController {
  constructor(
    private readonly gateway: AiGateway,
    private readonly scope: ManagerOpsScope,
    private readonly outcomes: ManagerOpsOutcomes,
    @Inject(AI_GATEWAY_RUNTIME) private readonly runtime: AiGatewayRuntime,
    @Optional() @Inject(AUDIT_JOB_ENQUEUER) private readonly audit?: AuditJobEnqueuer,
    @Optional() @Inject(ROOT_LOGGER) private readonly logger?: Logger,
  ) {}

  /** POST — a deterministic, cited, tier-0 answer, a typed refusal, or a typed gateway `unavailable`. */
  @Post("api/v1/ai/manager-ops/explain")
  @UseGuards(RolesGuard, NoPlatformAdminGuard)
  @Roles("owner", "tenant_admin")
  @Idempotent("required")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  // RT-1642: up to ten 200-row backlog pages, or the sync-ops summary aggregates.
  @ConsoleRateLimit("expensiveRead")
  async explain(
    @Req() request: TenantContextRequest,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Body(new ZodValidationPipe(ManagerOpsExplainRequestSchema)) body: ManagerOpsExplainRequest,
  ): Promise<OpsExplainBody> {
    const ctx = request.context;
    if (!ctx || ctx.tenantId === null) throw new UnauthorizedException("Unauthorized");
    // The kill switch comes first: with AI off, a caller learns nothing about stores.
    if (!this.runtime.isEnabled()) return { kind: "unavailable", family: "gateway", code: "feature_disabled_system" };
    const effective = await this.scope.assertAllowed(ctx, ctx.tenantId, body.storeId);

    const started = Date.now();
    const correlationId = request.requestId ?? randomUUID();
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
      recorded = this.outcomes.take(correlationId);
    }

    const mapped = mapOpsResult(result, recorded);
    if (mapped.kind === "not_found") throw new NotFoundException(NOT_FOUND_BODY);
    if (mapped.kind === "fault") throw new Error(`manager ops run failed: ${mapped.reason}`);
    if (mapped.body.kind !== "answer") return mapped.body;

    const answer: ManagerOpsAnswer = { ...mapped.body, ledger: { ...mapped.body.ledger, latency_ms: Math.max(0, Date.now() - started) } };
    this.emitAudit(request, ctx.tenantId, answer, body);
    return answer;
  }

  /** Fire-and-forget: the response never waits for, or fails on, the audit queue. */
  private emitAudit(request: TenantContextRequest, tenantId: string, answer: ManagerOpsAnswer, body: ManagerOpsExplainRequest): void {
    if (this.audit === undefined) return;
    const logFailure = (err: unknown): void => {
      this.logger?.error(
        { component: "manager_ops.audit", action: MOX_AUDIT_ACTION, request_id: request.requestId ?? null, err_class: err instanceof Error ? err.name : typeof err },
        "ManagerOps: audit enqueue failed",
      );
    };
    try {
      this.audit
        .enqueue({
          actor_user_id: request.principal?.userId ?? null,
          actor_label: null,
          tenant_id: tenantId,
          store_id: body.storeId,
          action: MOX_AUDIT_ACTION,
          target_type: null,
          target_id: null,
          request_id: request.requestId ?? null,
          metadata: auditMetadataOf(answer, body),
        })
        .catch(logFailure);
    } catch (err) {
      logFailure(err);
    }
  }
}
