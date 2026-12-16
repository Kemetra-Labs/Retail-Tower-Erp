/**
 * ConsoleCashierExceptionsController — RT-1837: the per-cashier exception summary
 * (`console-cashier-exceptions.openapi.yaml` 1.0.0-draft).
 *
 *   GET /api/v1/cashier-exceptions/summary  consoleGetCashierExceptionSummary
 *
 * Auth: exactly as `consoleGetSalesSummary`. The HUMAN `cookieAuth` session only → `SessionOnlyAdminGuard` (every
 * bearer is 401), `TenantContextGuard`, then `RolesGuard` + `@Roles("owner", "tenant_admin", "store_manager")`
 * (default deny → 404). The guards run before the query is validated, so a refused role is a 404 for any input. The
 * store scope is applied by the service.
 *
 * Refusals: a malformed query or cursor is 400 `validation_error`; a role or store outside the scope is the one
 * non-disclosing 404 of `console-sales`.
 *
 * Audit: one `cashier_exceptions.summary_read` per 200, emitted by the request audit interceptor. Metadata
 * (`annotateAudit`): the scope mode, the store, the range, the page size, whether a cursor was used and the number
 * of operator rows returned; never a figure and never an operator id.
 */
import { BadRequestException, Controller, Get, Header, NotFoundException, Query, Req, UnauthorizedException, UseGuards } from "@nestjs/common";

import { annotateAudit, Auditable } from "../audit";
import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../auth";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../console-rate-limit";
import { TenantContextGuard, type ResolvedContext, type TenantContextRequest } from "../context";
import {
  CASHIER_EXCEPTIONS_PAGE_SIZE_DEFAULT,
  CashierExceptionQuerySchema,
  InvalidCashierExceptionCursorError,
  type CashierExceptionQuery,
} from "./console-cashier-exceptions.query";
import {
  ConsoleCashierExceptionsService,
  type CashierExceptionInput,
  type CashierExceptionSummary,
} from "./console-cashier-exceptions.service";
import { StoreNotInScopeError } from "./console-sales.service";

/** The read's audit metadata: the request shape and the row count, never a figure or an operator id. */
export function cashierExceptionsAuditOf(query: CashierExceptionQuery, operatorCount: number): Record<string, unknown> {
  const { from, to, store_id: storeId = null, page_size: pageSize = CASHIER_EXCEPTIONS_PAGE_SIZE_DEFAULT } = query;
  return { scope: storeId === null ? "all_in_scope" : "store", store_id: storeId, from, to, page_size: pageSize, continued: query.cursor !== undefined, operator_count: operatorCount };
}

/** The service input of an authorized request: the tenant and scope from the session, the rest from the query. */
function inputOf(ctx: ResolvedContext, tenantId: string, query: CashierExceptionQuery): CashierExceptionInput {
  const { from, to, store_id: storeId = null, cursor = null, page_size: pageSize = CASHIER_EXCEPTIONS_PAGE_SIZE_DEFAULT } = query;
  return { tenantId, context: ctx, storeId, from, to, cursor, pageSize };
}

/** A service refusal as its HTTP error; anything else is rethrown. */
function refusalOf(err: unknown): unknown {
  if (err instanceof InvalidCashierExceptionCursorError) {
    return new BadRequestException({ code: "validation_error", message: err.message });
  }
  // A role and a store refusal cannot be told apart (FR-ISO-4).
  if (err instanceof StoreNotInScopeError) return new NotFoundException({ code: "not_found", message: "Not Found" });
  return err;
}

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard)
export class ConsoleCashierExceptionsController {
  constructor(private readonly service: ConsoleCashierExceptionsService) {}

  /** GET — per store × operator exception counts with their denominators and the store median of each rate. */
  @Get("api/v1/cashier-exceptions/summary")
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin", "store_manager")
  @Auditable("cashier_exceptions.summary_read")
  @Header("Cache-Control", "no-store")
  // RT-1837: an aggregate over up to 92 business days of every store in scope.
  @ConsoleRateLimit("expensiveRead")
  async summary(
    @Req() request: TenantContextRequest,
    @Query(new ZodValidationPipe(CashierExceptionQuerySchema)) query: CashierExceptionQuery,
  ): Promise<CashierExceptionSummary> {
    const ctx = request.context;
    if (!ctx || ctx.tenantId === null) throw new UnauthorizedException("Unauthorized");
    const body = await this.service.summary(inputOf(ctx, ctx.tenantId, query)).catch((err: unknown) => {
      throw refusalOf(err);
    });
    annotateAudit(request, cashierExceptionsAuditOf(query, body.operators.length));
    return body;
  }
}
