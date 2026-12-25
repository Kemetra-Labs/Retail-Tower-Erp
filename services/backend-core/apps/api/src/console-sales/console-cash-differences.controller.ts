/**
 * ConsoleCashDifferencesController — RTV-144 (`console-cash-differences.openapi.yaml`).
 *
 *   GET /api/v1/cash-differences  consoleGetCashDifferences
 *
 * Auth and scope as `consoleGetSalesSummary`: the human `cookieAuth` session only, roles `owner`,
 * `tenant_admin`, `store_manager` (anything else is 404), the store scope applied by the service.
 * Audit: one `cash_differences.read` per 200; never a figure.
 */
import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";

import { annotateAudit, Auditable } from "../audit";
import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../auth";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../console-rate-limit";
import { TenantContextGuard, type TenantContextRequest } from "../context";
import { CashDifferencesQuerySchema, type CashDifferencesQuery } from "./console-cash-differences.query";
import { ConsoleCashDifferencesService, type CashDifferences } from "./console-cash-differences.service";
import { StoreNotInScopeError } from "./console-sales.service";

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard)
export class ConsoleCashDifferencesController {
  constructor(private readonly service: ConsoleCashDifferencesService) {}

  @Get("api/v1/cash-differences")
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin", "store_manager")
  @Auditable("cash_differences.read")
  @Header("Cache-Control", "no-store")
  // An aggregate over up to 92 days of cash-up facts of every store in scope.
  @ConsoleRateLimit("expensiveRead")
  async list(
    @Req() request: TenantContextRequest,
    @Query(new ZodValidationPipe(CashDifferencesQuerySchema)) query: CashDifferencesQuery,
  ): Promise<CashDifferences> {
    const ctx = request.context;
    if (!ctx || ctx.tenantId === null) throw new UnauthorizedException("Unauthorized");
    const { from, to, store_id: storeId = null } = query;
    let body: CashDifferences;
    try {
      body = await this.service.list({ tenantId: ctx.tenantId, context: ctx, storeId, from, to });
    } catch (err) {
      if (err instanceof StoreNotInScopeError) throw new NotFoundException({ code: "not_found", message: "Not Found" });
      throw err;
    }
    annotateAudit(request, {
      scope: storeId === null ? "all_in_scope" : "store",
      store_id: storeId,
      from,
      to,
      store_count: body.stores.length,
    });
    return body;
  }
}
