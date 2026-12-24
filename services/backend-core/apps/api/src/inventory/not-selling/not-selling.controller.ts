/**
 * ConsoleNotSellingController — RTV-143: the runtime of the console not-selling stock list (`inventory/not-selling.yaml`).
 *
 *   GET /api/v1/inventory/not-selling   consoleListNotSellingStock
 *
 * Auth, scope and refusals as `consoleListReorderSuggestions`: the HUMAN `cookieAuth` session only (every bearer is 401),
 * then `owner` / `tenant_admin` / `store_manager` (default deny → the non-disclosing 404, before the query is validated).
 * A `store_id` outside the scope, of another tenant or soft-deleted is the same 404; there is no 403. A malformed,
 * repeated or unknown query key, or a cursor this query did not issue, is 400 `validation_error`. Not audited: an
 * inventory read with no money figure. Every 200 is `Cache-Control: no-store`. Console rate-limit class `expensiveRead`
 * (`classes/inventory/not-selling.rate-limit.yaml`).
 */
import {
  BadRequestException,
  Controller,
  Get,
  Header,
  NotFoundException,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";

import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { TenantContextGuard, type TenantContextRequest } from "../../context";
import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../../auth";
import { ConsoleRateLimit } from "../../console-rate-limit";
import { NotSellingCursorError } from "./not-selling.cursor";
import { ConsoleNotSellingQuerySchema, NOT_SELLING_LIMIT_DEFAULT, type ConsoleNotSellingQuery } from "./not-selling.query";
import { ConsoleNotSellingService, NotSellingNotFoundError, type ConsoleNotSellingList } from "./not-selling.service";

/** The tenant and resolved context `TenantContextGuard` put on the request. */
function callerOf(request: TenantContextRequest) {
  const context = request.context;
  if (context === undefined || context.tenantId === null) throw new UnauthorizedException("Unauthorized");
  return { tenantId: context.tenantId, context };
}

/** The service's refusals as HTTP errors (the 404 body equals the `RolesGuard` refusal); anything else is a 500. */
function httpErrorOf(err: unknown): never {
  if (err instanceof NotSellingNotFoundError) throw new NotFoundException({ code: "not_found", message: "Not Found" });
  if (err instanceof NotSellingCursorError) throw new BadRequestException(err.message);
  throw err;
}

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard)
export class ConsoleNotSellingController {
  constructor(private readonly service: ConsoleNotSellingService) {}

  @Get("api/v1/inventory/not-selling")
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin", "store_manager")
  @Header("Cache-Control", "no-store")
  // RTV-143: every movement of the scope's stores and 60 days of sales, aggregated, then a sort.
  @ConsoleRateLimit("expensiveRead")
  async list(
    @Req() request: TenantContextRequest,
    @Query(new ZodValidationPipe(ConsoleNotSellingQuerySchema)) query: ConsoleNotSellingQuery,
  ): Promise<ConsoleNotSellingList> {
    return await this.service
      .list({
        ...callerOf(request),
        storeId: query.store_id ?? null,
        limit: query.limit ?? NOT_SELLING_LIMIT_DEFAULT,
        cursor: query.cursor ?? null,
      })
      .catch(httpErrorOf);
  }
}
