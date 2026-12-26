/**
 * ConsoleSalesByProductController — RTV-167: `GET /api/v1/sales-by-product`
 * (`consoleGetSalesByProduct`, `console-sales-by-product.openapi.yaml`).
 *
 * Auth: the `console-sales` chain. The HUMAN `cookieAuth` session only, `TenantContextGuard`, then
 * `RolesGuard` (`owner`, `tenant_admin`, `store_manager`; default deny → 404). A store outside the
 * caller's scope is the same 404.
 *
 * Audit: one `console_sales.by_product_read` per 200, with the scope, the range and whether a cursor
 * was used; never a figure or a name.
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

import {
  BY_PRODUCT_PAGE_SIZE_DEFAULT,
  ConsoleSalesByProductQuerySchema,
  InvalidSalesByProductCursorError,
  type ConsoleSalesByProductQuery,
} from "./console-sales-by-product.query";
import { ConsoleSalesByProductService, type ConsoleSalesByProduct } from "./console-sales-by-product.service";
import { StoreNotInScopeError } from "./console-sales.service";
import { annotateAudit, Auditable } from "../audit";
import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../auth";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../console-rate-limit";
import { TenantContextGuard, type TenantContextRequest } from "../context";

/** The `console-sales` 404 body: a role and a store refusal cannot be told apart. */
const NOT_FOUND = { code: "not_found", message: "Not Found" } as const;

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard)
export class ConsoleSalesByProductController {
  constructor(private readonly service: ConsoleSalesByProductService) {}

  @Get("api/v1/sales-by-product")
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin", "store_manager")
  @Auditable("console_sales.by_product_read")
  @Header("Cache-Control", "no-store")
  // RTV-167: the sale lines of up to 31 business days of every store in scope.
  @ConsoleRateLimit("expensiveRead")
  async byProduct(
    @Req() request: TenantContextRequest,
    @Query(new ZodValidationPipe(ConsoleSalesByProductQuerySchema)) query: ConsoleSalesByProductQuery,
  ): Promise<ConsoleSalesByProduct> {
    const ctx = request.context;
    if (!ctx || ctx.tenantId === null) throw new UnauthorizedException("Unauthorized");
    let body: ConsoleSalesByProduct;
    try {
      body = await this.service.byProduct({
        tenantId: ctx.tenantId,
        context: ctx,
        storeId: query.store_id ?? null,
        from: query.from,
        to: query.to,
        cursor: query.cursor ?? null,
        pageSize: query.page_size ?? BY_PRODUCT_PAGE_SIZE_DEFAULT,
      });
    } catch (err) {
      if (err instanceof InvalidSalesByProductCursorError) {
        throw new BadRequestException({ code: "validation_error", message: err.message });
      }
      if (err instanceof StoreNotInScopeError) throw new NotFoundException(NOT_FOUND);
      throw err;
    }
    annotateAudit(request, {
      scope: body.scope,
      store_id: body.storeRef,
      from: body.from,
      to: body.to,
      continued: query.cursor !== undefined,
    });
    return body;
  }
}
