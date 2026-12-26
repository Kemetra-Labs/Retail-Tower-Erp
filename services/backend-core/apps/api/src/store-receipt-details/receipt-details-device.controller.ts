/**
 * StoreReceiptDetailsDeviceController — RTV-166: `posGetStoreReceiptDetails`.
 *
 *   GET /api/pos/v1/store/receipt-details
 *
 * Auth: the paired terminal's `devices` pairing token. Tenant and store come only from the device row; no query
 * parameter is accepted. Conditional read on a strong `ETag` of the body.
 */
import { Controller, Get, Query, Req, Res, UnauthorizedException, UseGuards } from "@nestjs/common";
import type { Response } from "express";

import { annotateAudit, Auditable } from "../audit";
import { DeviceBearer, PosDeviceAuthGuard } from "../auth";
import { readIfNoneMatch, sendConditionally } from "../common/conditional-read";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import type { TenantContextRequest } from "../context";
import { DeviceReadQuerySchema, IfNoneMatchSchema } from "./receipt-details.query";
import { receiptDetailsEtag, StoreReceiptDetailsService, type DeviceReceiptDetailsBody } from "./receipt-details.service";

@Controller()
export class StoreReceiptDetailsDeviceController {
  constructor(private readonly service: StoreReceiptDetailsService) {}

  @Get("api/pos/v1/store/receipt-details")
  @DeviceBearer()
  @UseGuards(PosDeviceAuthGuard)
  @Auditable("store_receipt_details.device_read")
  async read(
    @Req() request: TenantContextRequest,
    @Query(new ZodValidationPipe(DeviceReadQuerySchema)) _query: Record<string, never>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DeviceReceiptDetailsBody | undefined> {
    const ctx = request.context;
    if (!ctx || ctx.tenantId === null || ctx.storeId === null) throw new UnauthorizedException("Unauthorized");
    const wanted = readIfNoneMatch(IfNoneMatchSchema, request.headers["if-none-match"]);
    if (request.posDeviceId !== undefined) annotateAudit(request, { device_id: request.posDeviceId });

    const body = await this.service.deviceRead({ tenantId: ctx.tenantId, storeId: ctx.storeId });
    return sendConditionally(res, receiptDetailsEtag(body), wanted, body);
  }
}
