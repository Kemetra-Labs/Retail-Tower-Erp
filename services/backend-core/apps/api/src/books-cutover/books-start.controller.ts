/**
 * BooksStartController — RTV-81: the books start date of `console-books-cutover.openapi.yaml` 1.3.0-draft, on the same
 * session, deployment gate and roles as the books cutover. The owner and the tenant admin read; only the owner (or a
 * session platform admin) records or moves it, and only while recording is switched on, which no deployment can do in
 * this release (`BooksStartRecordingGuard`, the non-disclosing 404 before the role).
 */
import { Body, Controller, Get, HttpException, Param, Put, Req, UnauthorizedException, UseGuards } from "@nestjs/common";

import { annotateAudit, Auditable } from "../audit";
import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../auth";
import { TenantContextGuard, type TenantContextRequest } from "../context";
import { Idempotent } from "../idempotency";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { BooksCutoverOwnerGuard } from "./books-cutover-owner.guard";
import { BooksCutoverGateGuard } from "./books-cutover.gate";
import { SetBooksStartSchema, type SetBooksStartBody } from "./books-cutover.query";
import { BooksStartRecordingGuard } from "./books-start-recording.guard";
import { BooksStartRefusedError, BooksStartService, type BooksStartBody, type BooksStartRefusal } from "./books-start.service";
import { sessionTenant } from "./session-tenant";

const START = "api/v1/tenants/:tenant_id/books-start";

const REFUSAL_MESSAGES: Readonly<Record<BooksStartRefusal, string>> = {
  books_start_conflict: "The books start date changed since it was read. Reload and retry.",
  books_start_fixed: "The start day has begun, so the books start date can no longer change.",
  books_start_not_future: "The books start date must be a future day.",
  books_start_preconditions_unmet: "The books start date cannot be recorded until its conditions are met.",
};

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard, BooksCutoverGateGuard)
export class BooksStartController {
  constructor(private readonly service: BooksStartService) {}

  @Get(START)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  @Auditable("books_start.read")
  read(@Req() request: TenantContextRequest, @Param("tenant_id") tenantId: string): Promise<BooksStartBody> {
    const id = sessionTenant(request, tenantId);
    annotateAudit(request, { tenant_id: id });
    return this.service.read(id);
  }

  @Put(START)
  @UseGuards(BooksStartRecordingGuard, RolesGuard, BooksCutoverOwnerGuard)
  @Roles("owner", "tenant_admin")
  @Idempotent("required")
  async set(
    @Req() request: TenantContextRequest,
    @Param("tenant_id") tenantId: string,
    @Body(new ZodValidationPipe(SetBooksStartSchema)) body: SetBooksStartBody,
  ): Promise<BooksStartBody> {
    const id = sessionTenant(request, tenantId);
    const actorUserId = request.context?.userId ?? null;
    if (actorUserId === null) throw new UnauthorizedException("Unauthorized");
    try {
      return await this.service.set({ tenantId: id, actorUserId, requestId: request.requestId ?? null, ...body });
    } catch (err) {
      if (!(err instanceof BooksStartRefusedError)) throw err;
      const details = err.details === null ? {} : { details: err.details };
      throw new HttpException({ code: err.code, message: REFUSAL_MESSAGES[err.code], ...details }, err.status);
    }
  }
}
