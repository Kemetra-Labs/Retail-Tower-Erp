/**
 * BooksCutoverController — RT-1702: `console-books-cutover.openapi.yaml` 1.5.0-draft on the HUMAN `cookieAuth` session
 * (`SessionOnlyAdminGuard`). The deployment gate (`BooksCutoverGateGuard`, lab and synthetic tenants only) runs before
 * the role, so a tenant it does not admit gets the non-disclosing 404 whatever its role. `{tenant_id}` must be the
 * session's own tenant (any other is the 404). The owner and the tenant admin read; only the owner (or a session
 * platform admin) submits, or offers refused parts again (`BooksCutoverOwnerGuard`). Both writes are
 * `@Idempotent("required")` and write their own audit row in the service transaction; the read is `@Auditable`.
 */
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Param,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";

import { BooksCutoverOwnerGuard } from "./books-cutover-owner.guard";
import { BooksCutoverGateGuard } from "./books-cutover.gate";
import {
  OfferPartsAgainSchema,
  SubmitBooksCutoverSchema,
  type OfferPartsAgainBody,
  type SubmitBooksCutoverBody,
} from "./books-cutover.query";
import { OpeningBatchInvalidError } from "./books-cutover.rules";
import { sessionTenant } from "./session-tenant";
import { BooksCutoverRefusedError, BooksCutoverService, type BooksCutoverBody, type OlderPurchasesBody } from "./books-cutover.service";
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
  opening_look_needed: "Read the supplier balances from ERPNext again first: it also shows which opening documents exist there.",
  opening_documents_unsettled: "ERPNext holds opening documents that must be finished or cancelled there first.",
  opening_posted_part_changed:
    "ERPNext already holds part of this stock, and the file or a product or store mapping no longer matches it.",
  opening_item_repeated: "Two lines lead to the same ERPNext Item in the same warehouse.",
  opening_batch_unbalanced: "The opening balances do not balance.",
  opening_product_unmapped: "A product has no ERPNext Item yet.",
  opening_store_unmapped: "A store has no ERPNext warehouse yet.",
  books_start_mismatch: "The opening balances must use the books start date recorded for this tenant.",
  opening_preconditions_unmet: "The opening balances cannot be accepted until their conditions are met.",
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

  /** RTV-127 */
  @Get(`${CUTOVER}/older-purchases`)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  @Auditable("books_cutover.older_purchases_read")
  olderPurchases(@Req() request: TenantContextRequest, @Param("tenant_id") tenantId: string): Promise<OlderPurchasesBody> {
    const id = sessionTenant(request, tenantId);
    annotateAudit(request, { tenant_id: id });
    return this.service.olderPurchases(id);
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
    return this.service.submit({ tenantId: id, ...actorOf(request), body }).catch(refuse);
  }

  /** RTV-92: offer every refused part of the latest batch again. */
  @Post(`${CUTOVER}/parts/offer-again`)
  @HttpCode(200)
  @UseGuards(RolesGuard, BooksCutoverOwnerGuard)
  @Roles("owner", "tenant_admin")
  @Idempotent("required")
  offerAgain(
    @Req() request: TenantContextRequest,
    @Param("tenant_id") tenantId: string,
    @Body(new ZodValidationPipe(OfferPartsAgainSchema)) body: OfferPartsAgainBody,
  ): Promise<BooksCutoverBody> {
    const id = sessionTenant(request, tenantId);
    return this.service.offerAgain({ tenantId: id, ...actorOf(request), ...body }).catch(refuse);
  }
}

function actorOf(request: TenantContextRequest): { readonly actorUserId: string; readonly requestId: string | null } {
  const actorUserId = request.context?.userId ?? null;
  if (actorUserId === null) throw new UnauthorizedException("Unauthorized");
  return { actorUserId, requestId: request.requestId ?? null };
}

/** The service's refusals as the contract's 4xx; anything else propagates (500). */
function refuse(err: unknown): never {
  if (err instanceof OpeningBatchInvalidError) throw new BadRequestException({ code: "validation_error", message: err.message });
  if (err instanceof BooksCutoverRefusedError) {
    throw new HttpException({ code: err.code, message: REFUSAL_MESSAGES[err.code], ...(err.details && { details: err.details }) }, err.status);
  }
  throw err;
}
