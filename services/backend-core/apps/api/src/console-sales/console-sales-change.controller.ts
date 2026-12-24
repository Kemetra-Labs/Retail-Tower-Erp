/**
 * ConsoleSalesChangeController — RTV-145: `GET /api/v1/sales-change` (`consoleGetSalesChange`,
 * `console-sales-change.openapi.yaml`).
 *
 * Auth: the `console-sales` chain. The HUMAN `cookieAuth` session only, `TenantContextGuard`, then
 * `RolesGuard` (`owner`, `tenant_admin`, `store_manager`; default deny → 404). Behind the deployment
 * switch `CONSOLE_SALES_CHANGE_ENABLED` (off → 404). A store outside the caller's scope is the same 404.
 *
 * Audit: one `console_sales.change_read` per 200, with the store and the period; never a figure or a name.
 */
import { Controller, Get, Header, NotFoundException, Query, Req, UnauthorizedException, UseGuards } from "@nestjs/common";

import { annotateAudit, Auditable } from "../audit";
import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../auth";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../console-rate-limit";
import { TenantContextGuard, type TenantContextRequest } from "../context";
import { isSalesChangeEnabled } from "./console-sales-change.gate";
import type { ConsoleSalesChange } from "./console-sales-change.projections";
import { ConsoleSalesChangeQuerySchema, type ConsoleSalesChangeQuery } from "./console-sales-change.query";
import { ConsoleSalesChangeService } from "./console-sales-change.service";
import { StoreNotInScopeError } from "./console-sales.service";

/** The `console-sales` 404 body: a role, a store and the switch cannot be told apart. */
const NOT_FOUND = { code: "not_found", message: "Not Found" } as const;

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard)
export class ConsoleSalesChangeController {
  constructor(private readonly service: ConsoleSalesChangeService) {}

  @Get("api/v1/sales-change")
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin", "store_manager")
  @Auditable("console_sales.change_read")
  @Header("Cache-Control", "no-store")
  // RTV-145: one store's sales and sale lines over up to 56 business days.
  @ConsoleRateLimit("expensiveRead")
  async change(
    @Req() request: TenantContextRequest,
    @Query(new ZodValidationPipe(ConsoleSalesChangeQuerySchema)) query: ConsoleSalesChangeQuery,
  ): Promise<ConsoleSalesChange> {
    const ctx = request.context;
    if (!ctx || ctx.tenantId === null) throw new UnauthorizedException("Unauthorized");
    if (!isSalesChangeEnabled()) throw new NotFoundException(NOT_FOUND);
    let body: ConsoleSalesChange;
    try {
      body = await this.service.change({
        tenantId: ctx.tenantId,
        context: ctx,
        storeId: query.store_id.toLowerCase(),
        periodDays: query.period_days === "28" ? 28 : 7,
      });
    } catch (err) {
      if (err instanceof StoreNotInScopeError) throw new NotFoundException(NOT_FOUND);
      throw err;
    }
    annotateAudit(request, { store_id: body.storeRef, period_days: body.periodDays });
    return body;
  }
}
