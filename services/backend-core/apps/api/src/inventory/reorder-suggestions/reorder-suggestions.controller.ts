/**
 * ConsoleReorderSuggestionsController — RT-1840: the runtime of the console reorder suggestions
 * (`inventory/reorder-suggestions.yaml`), a deterministic reorder proposal per store × product for a person to review.
 *
 *   GET /api/v1/inventory/reorder-suggestions                          consoleListReorderSuggestions
 *   GET /api/v1/inventory/reorder-suggestions/{productId}/explanation  consoleGetReorderExplanation (RTV-54)
 *
 * Everything below holds for both.
 *
 * Auth (as `consoleListLowStock`): the HUMAN `cookieAuth` session only → `SessionOnlyAdminGuard` (every bearer is 401),
 * `TenantContextGuard`, then `RolesGuard` + `@Roles("owner", "tenant_admin", "store_manager")` (default deny → the
 * non-disclosing 404). The guards run before the query is validated, so a refused role is a 404 for any input. The store
 * scope is applied by the service; a `store_id` outside it, of another tenant or soft-deleted is the same 404, and so is a
 * product the store does not carry. There is no 403.
 *
 * Refusals: a malformed, repeated or unknown query key is 400 `validation_error` (the pipe); a cursor this query did not
 * issue is the same 400 (the service). Not audited: an inventory read with no money figure, as `consoleListLowStock`
 * and `getOnHand`. Every 200 is `Cache-Control: no-store`. Console rate-limit class `expensiveRead`
 * (`classes/inventory/reorder-suggestions.rate-limit.yaml`).
 */
import {
  BadRequestException,
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";

import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../../auth";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../../console-rate-limit";
import { TenantContextGuard, type TenantContextRequest } from "../../context";
import { ReorderExplanationService, type ReorderExplanation } from "./reorder-explanation.service";
import { ReorderSuggestionsCursorError } from "./reorder-suggestions.cursor";
import {
  ConsoleReorderExplanationQuerySchema,
  ConsoleReorderSuggestionsQuerySchema,
  REORDER_LIMIT_DEFAULT,
  REORDER_TARGET_DEFAULT,
  ExplainedProductIdSchema,
  type ConsoleReorderExplanationQuery,
  type ConsoleReorderSuggestionsQuery,
} from "./reorder-suggestions.query";
import {
  ConsoleReorderSuggestionsService,
  ReorderNotFoundError,
  type ConsoleReorderSuggestionList,
} from "./reorder-suggestions.service";

/** The one 404 body of this surface, equal to the `RolesGuard` refusal (FR-ISO-4). */
const REFUSED_STORE = { code: "not_found", message: "Not Found" } as const;

/** The service's refusals as HTTP errors; anything else propagates (500). */
function refusalOf(err: unknown): unknown {
  if (err instanceof ReorderNotFoundError) return new NotFoundException(REFUSED_STORE);
  if (err instanceof ReorderSuggestionsCursorError) return new BadRequestException(err.message);
  return err;
}

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard)
export class ConsoleReorderSuggestionsController {
  constructor(
    private readonly service: ConsoleReorderSuggestionsService,
    private readonly explanations: ReorderExplanationService,
  ) {}

  @Get("api/v1/inventory/reorder-suggestions")
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin", "store_manager")
  @Header("Cache-Control", "no-store")
  // RT-1840: sales, returns, lost demand and on-hand aggregated over every evaluated pair of the scope, then a sort.
  @ConsoleRateLimit("expensiveRead")
  async list(
    @Req() request: TenantContextRequest,
    @Query(new ZodValidationPipe(ConsoleReorderSuggestionsQuerySchema)) query: ConsoleReorderSuggestionsQuery,
  ): Promise<ConsoleReorderSuggestionList> {
    const ctx = request.context;
    if (ctx === undefined || ctx.tenantId === null) throw new UnauthorizedException("Unauthorized");
    return await this.service
      .list({
        tenantId: ctx.tenantId,
        context: ctx,
        storeId: query.store_id ?? null,
        targetCoverDays: query.target_cover_days ?? REORDER_TARGET_DEFAULT,
        leadTimeDays: query.lead_time_days ?? 0,
        demandChangePercent: query.demand_change_percent ?? 0,
        limit: query.limit ?? REORDER_LIMIT_DEFAULT,
        cursor: query.cursor ?? null,
      })
      .catch((err: unknown) => {
        throw refusalOf(err);
      });
  }

  @Get("api/v1/inventory/reorder-suggestions/:productId/explanation")
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin", "store_manager")
  @Header("Cache-Control", "no-store")
  // RTV-54: one pair, but every sale line of the product since its last count is checked.
  @ConsoleRateLimit("expensiveRead")
  async explain(
    @Req() request: TenantContextRequest,
    @Param("productId", new ZodValidationPipe(ExplainedProductIdSchema)) productId: string,
    @Query(new ZodValidationPipe(ConsoleReorderExplanationQuerySchema)) query: ConsoleReorderExplanationQuery,
  ): Promise<ReorderExplanation> {
    const ctx = request.context;
    if (ctx === undefined || ctx.tenantId === null) throw new UnauthorizedException("Unauthorized");
    return await this.explanations
      .explain({ tenantId: ctx.tenantId, context: ctx, storeId: query.store_id, productId })
      .catch((err: unknown) => {
        throw refusalOf(err);
      });
  }
}
