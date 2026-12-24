/**
 * Shop side of `support-access.openapi.yaml` (RTV-58): the owner approves,
 * declines or stops support access to the active tenant, closes the review of an
 * emergency entry and reads the notices. Human cookie session
 * only. There is no `RolesGuard` on purpose: it lets a platform admin through,
 * and the service refuses staff and requires a real membership instead.
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";

import { SessionOnlyAdminGuard } from "../auth";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../console-rate-limit";
import { TenantContextGuard, type TenantContextRequest } from "../context";
import type { GrantPage, ShopGrantBody } from "./support-access.bodies";
import {
  ApproveSupportAccessSchema,
  ListShopSupportAccessSchema,
  type ApproveSupportAccessInput,
  type ListShopSupportAccessQuery,
} from "./support-access.dto";
import { SupportAccessService } from "./support-access.service";
import { SupportEmergencyService, type NoticeBody } from "./support-emergency.service";

@Controller("api/v1/support-access")
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard)
export class ShopSupportAccessController {
  constructor(
    private readonly service: SupportAccessService,
    private readonly emergency: SupportEmergencyService,
  ) {}

  @Get()
  async list(
    @Req() request: TenantContextRequest,
    @Query(new ZodValidationPipe(ListShopSupportAccessSchema)) query: ListShopSupportAccessQuery,
  ): Promise<GrantPage<ShopGrantBody>> {
    return await this.service.listShop(request.context, query);
  }

  @Post(":grant_id/approve")
  @HttpCode(HttpStatus.OK)
  async approve(
    @Req() request: TenantContextRequest,
    @Param("grant_id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ApproveSupportAccessSchema)) body: ApproveSupportAccessInput,
  ): Promise<ShopGrantBody> {
    return await this.service.approve(request.context, id, body.duration_hours, request.requestId ?? null);
  }

  @Post(":grant_id/decline")
  @HttpCode(HttpStatus.OK)
  async decline(
    @Req() request: TenantContextRequest,
    @Param("grant_id", ParseUUIDPipe) id: string,
  ): Promise<ShopGrantBody> {
    return await this.service.decline(request.context, id, request.requestId ?? null);
  }

  @Post(":grant_id/stop")
  @HttpCode(HttpStatus.OK)
  // Stopping access must not starve behind ordinary writes.
  @ConsoleRateLimit("incidentControl")
  async stop(
    @Req() request: TenantContextRequest,
    @Param("grant_id", ParseUUIDPipe) id: string,
  ): Promise<ShopGrantBody> {
    return await this.service.stop(request.context, id, request.requestId ?? null);
  }

  @Post(":grant_id/close-review")
  @HttpCode(HttpStatus.OK)
  async closeReview(
    @Req() request: TenantContextRequest,
    @Param("grant_id", ParseUUIDPipe) id: string,
  ): Promise<ShopGrantBody> {
    return await this.emergency.closeReview(request.context, id, request.requestId ?? null);
  }

  @Get("notices")
  async listNotices(@Req() request: TenantContextRequest): Promise<{ readonly items: readonly NoticeBody[] }> {
    return await this.emergency.listNotices(request.context);
  }

  @Post("notices/:notice_id/seen")
  @HttpCode(HttpStatus.OK)
  async markNoticeSeen(
    @Req() request: TenantContextRequest,
    @Param("notice_id", ParseUUIDPipe) id: string,
  ): Promise<NoticeBody> {
    return await this.emergency.markSeen(request.context, id);
  }
}
