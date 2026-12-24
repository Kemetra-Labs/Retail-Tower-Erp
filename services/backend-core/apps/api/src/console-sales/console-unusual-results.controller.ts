/**
 * ConsoleUnusualResultsController — RTV-82 (`console-unusual-results.openapi.yaml`).
 *
 *   GET /api/v1/unusual-results  consoleListUnusualResults
 *
 * Auth and scope as `consoleGetSalesSummary`: the human `cookieAuth` session only, roles `owner`,
 * `tenant_admin`, `store_manager` (anything else is 404), the store scope applied by the service.
 * Audit: one `unusual_results.read` per 200; never a figure.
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
import { z } from "zod";

import { annotateAudit, Auditable } from "../audit";
import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../auth";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../console-rate-limit";
import { TenantContextGuard, type TenantContextRequest } from "../context";
import { StoreNotInScopeError } from "./console-sales.service";
import { ConsoleUnusualResultsService, type UnusualResults } from "./console-unusual-results.service";

const UnusualResultsQuerySchema = z
  .object({
    store_id: z
      .string()
      .uuid()
      .transform((id) => id.toLowerCase())
      .optional(),
  })
  .strict();

type UnusualResultsQuery = z.infer<typeof UnusualResultsQuerySchema>;

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard)
export class ConsoleUnusualResultsController {
  constructor(private readonly service: ConsoleUnusualResultsService) {}

  @Get("api/v1/unusual-results")
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin", "store_manager")
  @Auditable("unusual_results.read")
  @Header("Cache-Control", "no-store")
  // An aggregate over nine days of every store in scope.
  @ConsoleRateLimit("expensiveRead")
  async list(
    @Req() request: TenantContextRequest,
    @Query(new ZodValidationPipe(UnusualResultsQuerySchema)) query: UnusualResultsQuery,
  ): Promise<UnusualResults> {
    const ctx = request.context;
    if (!ctx || ctx.tenantId === null) throw new UnauthorizedException("Unauthorized");
    let body: UnusualResults;
    try {
      body = await this.service.list({ tenantId: ctx.tenantId, context: ctx, storeId: query.store_id ?? null });
    } catch (err) {
      if (err instanceof StoreNotInScopeError) throw new NotFoundException({ code: "not_found", message: "Not Found" });
      throw err;
    }
    annotateAudit(request, {
      scope: body.scope,
      store_id: body.storeRef,
      store_count: body.storesInScope,
      stores_listed: body.stores.length,
    });
    return body;
  }
}
