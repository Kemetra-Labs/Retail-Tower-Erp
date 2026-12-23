/**
 * PosPricingController — RTV-20 B3: the till's pricing stream (`pricing/pos-pricing.yaml`).
 *
 * Auth: the paired terminal's token only (`PosDeviceAuthGuard`); tenant and Store come only from the
 * device row. Order of refusals: 401, then 409 `pos_upgrade_required`, then 400, then 404 / 409.
 * `X-Server-Time` is set only on an answer a till may anchor its clock to, never on an error.
 * No operation writes an audit row.
 */
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";

import { DeviceBearer, PosDeviceAuthGuard } from "../../auth";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import type { TenantContextRequest } from "../../context";
import { IF_NONE_MATCH } from "./manifest-tag";
import { PosPricingCapableGuard } from "./pos-pricing-capable.guard";
import {
  ClockIncidentReportSchema,
  NoQuerySchema,
  PricingAckSchema,
  SnapshotQuerySchema,
  type ClockIncidentReport,
  type PricingAck,
  type SnapshotQuery,
} from "./pos-pricing.dto";
import type { DeviceScope } from "./pos-pricing.repository";
import { PosPricingService, type ManifestBody, type SnapshotBody } from "./pos-pricing.service";

function deviceScope(request: TenantContextRequest): DeviceScope {
  const { context, posDeviceId } = request;
  if (!context || context.tenantId === null || context.storeId === null || posDeviceId === undefined) {
    throw new UnauthorizedException("Unauthorized");
  }
  return { tenantId: context.tenantId, storeId: context.storeId, deviceId: posDeviceId };
}

/** The tag in its strong form (the comparison is weak), or null when the header is absent. */
function appliedTag(ifNoneMatch: string | undefined): string | null {
  if (ifNoneMatch === undefined) return null;
  const match = IF_NONE_MATCH.exec(ifNoneMatch);
  if (match === null) throw new BadRequestException({ code: "validation_error", message: "If-None-Match must be one ETag." });
  return match[1]!;
}

const NO_CACHE = "no-cache, private";

@Controller("api/pos/v1/pricing")
export class PosPricingController {
  constructor(private readonly service: PosPricingService) {}

  @Get("manifest")
  @DeviceBearer()
  @UseGuards(PosDeviceAuthGuard, PosPricingCapableGuard)
  async manifest(
    @Req() request: TenantContextRequest,
    @Headers("if-none-match") ifNoneMatch: string | undefined,
    @Query(new ZodValidationPipe(NoQuerySchema)) _query: Record<string, never>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ManifestBody | undefined> {
    const { etag, serverTime, body } = await this.service.manifest(deviceScope(request), appliedTag(ifNoneMatch));
    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", NO_CACHE);
    res.setHeader("X-Server-Time", serverTime);
    if (body !== null) return body;
    res.status(304);
    return undefined;
  }

  @Get("snapshot")
  @DeviceBearer()
  @UseGuards(PosDeviceAuthGuard, PosPricingCapableGuard)
  async snapshot(
    @Req() request: TenantContextRequest,
    @Query(new ZodValidationPipe(SnapshotQuerySchema)) query: SnapshotQuery,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SnapshotBody> {
    const page = await this.service.snapshot(deviceScope(request), query);
    res.setHeader("Cache-Control", NO_CACHE);
    res.setHeader("X-Server-Time", page.serverTime);
    return page;
  }

  @Post("acks")
  @HttpCode(202)
  @DeviceBearer()
  @UseGuards(PosDeviceAuthGuard, PosPricingCapableGuard)
  async acknowledge(
    @Req() request: TenantContextRequest,
    @Body(new ZodValidationPipe(PricingAckSchema)) ack: PricingAck,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    res.setHeader("X-Server-Time", await this.service.acknowledge(deviceScope(request), ack));
  }

  @Post("clock-incidents")
  @HttpCode(202)
  @DeviceBearer()
  @UseGuards(PosDeviceAuthGuard, PosPricingCapableGuard)
  async reportIncidents(
    @Req() request: TenantContextRequest,
    @Body(new ZodValidationPipe(ClockIncidentReportSchema)) report: ClockIncidentReport,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    res.setHeader("X-Server-Time", await this.service.reportIncidents(deviceScope(request), report));
  }
}
