/** Shop side of `owner-recovery.openapi.yaml` (RTV-58). Guards as on `ShopSupportAccessController`, for the same reason. */
import { Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req, UseGuards } from "@nestjs/common";

import { SessionOnlyAdminGuard } from "../auth";
import { ConsoleRateLimit } from "../console-rate-limit";
import { TenantContextGuard, type TenantContextRequest } from "../context";
import type { ShopOwnerRecoveryBody } from "./owner-recovery.bodies";
import { ShopOwnerRecoveryService } from "./shop-owner-recovery.service";

@Controller("api/v1/support-access/owner-recoveries")
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard)
export class ShopOwnerRecoveryController {
  constructor(private readonly service: ShopOwnerRecoveryService) {}

  @Get()
  async list(@Req() request: TenantContextRequest): Promise<{ readonly items: readonly ShopOwnerRecoveryBody[] }> {
    return await this.service.list(request.context);
  }

  @Post(":recovery_id/cancel")
  @HttpCode(HttpStatus.OK)
  // Stopping it must not starve behind ordinary writes.
  @ConsoleRateLimit("incidentControl")
  async cancel(
    @Req() request: TenantContextRequest,
    @Param("recovery_id", ParseUUIDPipe) id: string,
  ): Promise<ShopOwnerRecoveryBody> {
    return await this.service.cancel(request.context, id, request.requestId ?? null);
  }
}
