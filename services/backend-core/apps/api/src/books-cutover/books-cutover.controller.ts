/**
 * BooksCutoverController — RT-1702: `console-books-cutover.openapi.yaml` 1.1.0-draft on the HUMAN `cookieAuth` session
 * (`SessionOnlyAdminGuard`). The deployment gate (`BooksCutoverGateGuard`, lab and synthetic tenants only) runs before
 * the role, so a tenant it does not admit gets the non-disclosing 404 whatever its role. `{tenant_id}` must be the
 * session's own tenant (any other is the 404). The owner and the tenant admin read; only the owner (or a session
 * platform admin) submits (`BooksCutoverOwnerGuard`). The submit is `@Idempotent("required")` and writes its own
 * `books_cutover.batch_submitted` audit row in the service transaction; the read is `@Auditable`.
 */
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";

import { BooksCutoverOwnerGuard } from "./books-cutover-owner.guard";
import { BOOKS_CUTOVER_NOT_FOUND, BooksCutoverGateGuard } from "./books-cutover.gate";
import { PathIdSchema, SubmitBooksCutoverSchema, type SubmitBooksCutoverBody } from "./books-cutover.query";
import { OpeningBatchInvalidError } from "./books-cutover.rules";
import { BooksCutoverRefusedError, BooksCutoverService, type BooksCutoverBody } from "./books-cutover.service";
import { annotateAudit, Auditable } from "../audit";
import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../auth";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { TenantContextGuard, type TenantContextRequest } from "../context";
import { Idempotent } from "../idempotency";

const CUTOVER = "api/v1/tenants/:tenant_id/books-cutover";

const REFUSAL_MESSAGES: Readonly<Record<BooksCutoverRefusedError["code"], string>> = {
  books_cutover_changed_concurrently: "The books cutover changed since it was read. Reload and retry.",
  books_cutover_already_posted:
    "This tenant already has an opening balance batch. Correct posted balances with an adjusting Journal Entry in ERPNext.",
  opening_batch_unbalanced: "The opening balances do not balance.",
  opening_product_unmapped: "A product has no ERPNext Item yet.",
  opening_store_unmapped: "A store has no ERPNext warehouse yet.",
  opening_connector_not_ready: "The ERPNext connector does not accept opening balances yet.",
};

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard, BooksCutoverGateGuard)
export class BooksCutoverController {
  constructor(private readonly service: BooksCutoverService) {}

  @Get(CUTOVER)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  @Auditable("books_cutover.read")
  read(@Req() request: TenantContextRequest, @Param("tenant_id") tenantId: string): Promise<BooksCutoverBody> {
    const id = sessionTenant(request, tenantId);
    annotateAudit(request, { tenant_id: id });
    return this.service.read(id);
  }

  @Post(`${CUTOVER}/batches`)
  @HttpCode(201)
  @UseGuards(RolesGuard, BooksCutoverOwnerGuard)
  @Roles("owner", "tenant_admin")
  @Idempotent("required")
  submit(
    @Req() request: TenantContextRequest,
    @Param("tenant_id") tenantId: string,
    @Body(new ZodValidationPipe(SubmitBooksCutoverSchema)) body: SubmitBooksCutoverBody,
  ): Promise<BooksCutoverBody> {
    const id = sessionTenant(request, tenantId);
    const actorUserId = request.context?.userId ?? null;
    if (actorUserId === null) throw new UnauthorizedException("Unauthorized");
    return mapErrors(() => this.service.submit({ tenantId: id, actorUserId, requestId: request.requestId ?? null, body }));
  }
}

/** The session tenant, when `{tenant_id}` names it; any other tenant is the 404 (a malformed id is a 400). */
function sessionTenant(request: TenantContextRequest, tenantId: string): string {
  const sessionTenantId = request.context?.tenantId ?? null;
  if (sessionTenantId === null) throw new UnauthorizedException("Unauthorized");
  const named = PathIdSchema.safeParse(tenantId);
  if (!named.success) throw new BadRequestException({ code: "validation_error", message: "tenant_id must be a valid UUID." });
  if (named.data !== sessionTenantId.toLowerCase()) throw new NotFoundException(BOOKS_CUTOVER_NOT_FOUND);
  return sessionTenantId;
}

/** Maps the service's refusals to the contract's 4xx; anything else propagates (500). */
async function mapErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof OpeningBatchInvalidError) throw new BadRequestException({ code: "validation_error", message: err.message });
    if (err instanceof BooksCutoverRefusedError) {
      throw new HttpException({ code: err.code, message: REFUSAL_MESSAGES[err.code] }, err.status);
    }
    throw err;
  }
}
