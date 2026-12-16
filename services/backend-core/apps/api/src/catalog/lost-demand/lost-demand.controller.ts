/**
 * LostDemandController — RT-1695: the lost-demand record (`catalog/lost-demand.yaml` 1.1.0-draft since RT-1844).
 *
 *   POST /api/pos/v1/catalog/lost-demand          posCaptureLostDemand
 *   GET  /api/v1/catalog/lost-demand/summary      consoleGetLostDemandSummary
 *
 * POS capture (the `posCaptureItem` pattern): `LostDemandCaptureAuthGuard` (RT-1844, 1.1.0-draft: the `pos_operator`
 * envelope through `PosOperatorAuthGuard`, re-verified live, or the paired device token plus a verified cashier claim
 * `operator_user_id`) → `PosWriteRateLimitGuard` (per device, bucket `posWriteLostDemand`, 429 `RATE_LIMITED`) →
 * `TenantContextGuard`; `@Idempotent("required")` engages the shared `IdempotencyInterceptor` (72 h replay, 409 on a
 * reused key with another body); the `Idempotency-Key` must equal `client_event_id`, which the 0151 unique key keeps
 * durable after the TTL. Tenant, store and operator come from the resolved context, the terminal from the device the
 * guard recovered (`request.posDeviceId`); a request without any of them is 401. Status: 201 when the event is
 * written, 200 when it was already recorded (`@Res({ passthrough: true })`, so the interceptors still see the body).
 *
 * Console summary (the `consoleGetSalesByStore` pattern): the session cookie only (`SessionOnlyAdminGuard`) → `TenantContextGuard` → `RolesGuard`
 * with `@Roles("owner", "tenant_admin", "store_manager")` (default deny → the non-disclosing 404), `no-store`, the
 * console rate limit, one `lost_demand.summary_read` audit per 200.
 *
 * Audit metadata never carries the description, the barcode, a figure, the terminal or the operator.
 */
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpStatus,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";

import { annotateAudit, Auditable } from "../../audit";
import {
  DeviceBearer,
  PosWriteRateLimitBucket,
  PosWriteRateLimitGuard,
  Roles,
  RolesGuard,
  SessionOnlyAdminGuard,
} from "../../auth";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../../console-rate-limit";
import { TenantContextGuard, type TenantContextRequest } from "../../context";
import { Idempotent } from "../../idempotency";
import {
  CaptureLostDemandSchema,
  LostDemandSummaryQuerySchema,
  type CaptureLostDemandBody,
  type LostDemandSummaryQuery,
} from "./lost-demand.dto";
import type { LostDemandEventRow } from "./lost-demand.repository";
import type { LostDemandSummary } from "./lost-demand.summary";
import { LostDemandCaptureAuthGuard } from "./lost-demand-capture-auth.guard";
import { LostDemandService, type CapturePrincipal } from "./lost-demand.service";

/** Wire shape of the contract's `LostDemandEvent`. */
interface LostDemandEventBody {
  readonly id: string;
  readonly client_event_id: string;
  readonly store_id: string;
  readonly reason: string;
  readonly item_kind: string;
  readonly product_id: string | null;
  readonly quantity_requested: number;
  readonly business_day: string;
  readonly captured_at: string;
  readonly received_at: string;
  readonly source: string;
}

function toEventBody(row: LostDemandEventRow): LostDemandEventBody {
  return {
    id: row.id,
    client_event_id: row.client_event_id,
    store_id: row.store_id,
    reason: row.reason,
    item_kind: row.item_kind,
    product_id: row.product_id,
    quantity_requested: row.quantity_requested,
    business_day: row.business_day,
    captured_at: row.captured_at.toISOString(),
    received_at: row.received_at.toISOString(),
    source: row.source,
  };
}

/** Every id of the capture from the authenticated principal; 401 when one is missing. */
function capturePrincipalOf(request: TenantContextRequest): CapturePrincipal {
  const ctx = request.context;
  if (!ctx?.tenantId || !ctx.storeId || !ctx.userId || !request.posDeviceId) {
    throw new UnauthorizedException("Unauthorized");
  }
  return { tenantId: ctx.tenantId, storeId: ctx.storeId, operatorId: ctx.userId, terminalId: request.posDeviceId };
}

/** The `Idempotency-Key` must name the event: equal to `client_event_id` (any case). */
function assertKeyNamesEvent(request: TenantContextRequest, body: CaptureLostDemandBody): void {
  const key = request.headers["idempotency-key"];
  if (typeof key !== "string" || key.toLowerCase() !== body.client_event_id) {
    throw new BadRequestException({
      code: "validation_error",
      message: "Idempotency-Key must equal client_event_id.",
    });
  }
}

/** The `lost_demand.summary_read` metadata: the request and the row count, never a figure. */
function summaryAuditOf(query: LostDemandSummaryQuery, rowCount: number): Record<string, unknown> {
  return {
    from: query.from,
    to: query.to,
    store_id: query.store_id ?? null,
    reason: query.reason ?? null,
    group_by: query.group_by,
    limit: query.limit,
    row_count: rowCount,
  };
}

@Controller()
export class LostDemandController {
  constructor(private readonly service: LostDemandService) {}

  /** POST — one lost-demand event from an explicit cashier action. */
  @Post("api/pos/v1/catalog/lost-demand")
  // RT-1844: two alternative credentials (the envelope, or the device plus a verified cashier claim). @DeviceBearer
  // makes the global FailClosedAuthGuard defer to the composite, which authenticates both paths.
  @DeviceBearer()
  @UseGuards(LostDemandCaptureAuthGuard, PosWriteRateLimitGuard, TenantContextGuard)
  @PosWriteRateLimitBucket("posWriteLostDemand")
  @Idempotent("required")
  @Auditable("lost_demand.captured")
  async posCaptureLostDemand(
    @Req() request: TenantContextRequest,
    @Body(new ZodValidationPipe(CaptureLostDemandSchema)) body: CaptureLostDemandBody,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LostDemandEventBody> {
    const principal = capturePrincipalOf(request);
    assertKeyNamesEvent(request, body);
    const outcome = await this.service.capture(principal, body);
    annotateAudit(request, {
      reason: body.reason,
      item_kind: body.item_kind,
      quantity_requested: body.quantity_requested,
      business_day: body.business_day,
      already_recorded: outcome.kind === "recorded",
    });
    res.status(outcome.kind === "created" ? HttpStatus.CREATED : HttpStatus.OK);
    return toEventBody(outcome.event);
  }

  /** GET — aggregate counts over a business-date range in the caller's store scope. */
  @Get("api/v1/catalog/lost-demand/summary")
  @UseGuards(SessionOnlyAdminGuard, TenantContextGuard, RolesGuard)
  @Roles("owner", "tenant_admin", "store_manager")
  @Auditable("lost_demand.summary_read")
  @Header("Cache-Control", "no-store")
  // RT-1695: a grouped count over up to 92 business days of every store in scope.
  @ConsoleRateLimit("expensiveRead")
  async consoleGetLostDemandSummary(
    @Req() request: TenantContextRequest,
    @Query(new ZodValidationPipe(LostDemandSummaryQuerySchema)) query: LostDemandSummaryQuery,
  ): Promise<LostDemandSummary> {
    const ctx = request.context;
    if (!ctx || ctx.tenantId === null) throw new UnauthorizedException("Unauthorized");
    const body = await this.service.summary({ tenantId: ctx.tenantId, context: ctx, query });
    annotateAudit(request, summaryAuditOf(query, body.rows.length));
    return body;
  }
}
