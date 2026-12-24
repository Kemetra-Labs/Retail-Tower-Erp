/**
 * AnswerFeedbackController — RTV-85: "was this right?" on an Ask answer (contract
 * `ai-answer-feedback.openapi.yaml` 1.0.0-draft).
 *
 *   POST /api/v1/ai/answer-feedback  consoleRateAiAnswer  -> 204
 *
 * Auth: the guards of the explain routes (the human session, the tenant, a manager role, no platform
 * admin), then the rated Ask's own roles, which are narrower for the sync Ask. A refusal, and every call
 * while the AI kill switch is off, is the same non-disclosing 404.
 *
 * A rating is one `ai.answer.rated` audit event and nothing else: no table, no reaction, and never the
 * question, a figure or a store. A same-key retry is replayed by the idempotency store, so it adds none.
 */
import { Body, Controller, Header, HttpCode, HttpStatus, Inject, NotFoundException, Post, Req, UseGuards } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool } from "pg";

import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../../auth";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../../console-rate-limit";
import { MembershipRepository, TenantContextGuard, findCallerRoleCode, type TenantContextRequest } from "../../context";
import { PG_POOL } from "../../database";
import { Idempotent } from "../../idempotency";
import { NOT_FOUND_BODY, NoPlatformAdminGuard } from "../manager-sales/msx.scope";
import { Tier0RouteKit } from "../tier0/route";
import { ANSWER_RATED_AUDIT_ACTION, AnswerFeedbackRequestSchema, RATED_ASKS, type AnswerFeedbackRequest } from "./answer-feedback.request";

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard)
export class AnswerFeedbackController {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
    private readonly kit: Tier0RouteKit,
  ) {}

  @Post("api/v1/ai/answer-feedback")
  @UseGuards(RolesGuard, NoPlatformAdminGuard)
  @Roles("owner", "tenant_admin", "store_manager")
  @Idempotent("required")
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header("Cache-Control", "no-store")
  @ConsoleRateLimit("write")
  async rate(
    @Req() request: TenantContextRequest,
    @Body(new ZodValidationPipe(AnswerFeedbackRequestSchema)) body: AnswerFeedbackRequest,
  ): Promise<void> {
    const { ctx, tenantId } = this.kit.sessionOf(request);
    if (this.kit.killSwitchBody() !== null) throw new NotFoundException(NOT_FOUND_BODY);
    const role = await runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, (client) =>
      findCallerRoleCode(this.memberships, client, { tenantId, context: ctx }),
    );
    const allowed: readonly string[] = RATED_ASKS[body.featureId].roles;
    if (role === null || !allowed.includes(role)) throw new NotFoundException(NOT_FOUND_BODY);

    this.kit.emitAudit(request, {
      tenantId,
      storeId: null,
      action: ANSWER_RATED_AUDIT_ACTION,
      component: "answer_feedback.audit",
      failureMessage: "AnswerFeedback: audit enqueue failed",
      metadata: { feature_id: body.featureId, template_id: body.templateId, verdict: body.verdict, ...(body.reason === undefined ? {} : { reason: body.reason }) },
    });
  }
}
