/**
 * Staff side of `support-access.openapi.yaml` (RTV-58): ask a shop's owner for
 * access, list, withdraw and end the caller's own. Human cookie session only;
 * the platform-admin check is the service's. No active tenant is needed.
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

import { SessionOnlyAdminGuard, type AuthedRequest } from "../auth";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../console-rate-limit";
import {
  ListOwnSupportAccessSchema,
  RequestSupportAccessSchema,
  type ListOwnSupportAccessQuery,
  type RequestSupportAccessInput,
} from "./support-access.dto";
import { SupportAccessService, type GrantPage, type StaffGrantBody } from "./support-access.service";

@Controller("api/v1/platform/support-access")
@UseGuards(SessionOnlyAdminGuard)
export class PlatformSupportAccessController {
  constructor(private readonly service: SupportAccessService) {}

  @Get()
  async list(
    @Req() request: AuthedRequest,
    @Query(new ZodValidationPipe(ListOwnSupportAccessSchema)) query: ListOwnSupportAccessQuery,
  ): Promise<GrantPage<StaffGrantBody>> {
    return await this.service.listOwn(request.principal, query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async request(
    @Req() request: AuthedRequest,
    @Body(new ZodValidationPipe(RequestSupportAccessSchema)) body: RequestSupportAccessInput,
  ): Promise<StaffGrantBody> {
    return await this.service.request(request.principal, body, request.requestId ?? null);
  }

  @Post(":grant_id/withdraw")
  @HttpCode(HttpStatus.OK)
  async withdraw(@Req() request: AuthedRequest, @Param("grant_id", ParseUUIDPipe) id: string): Promise<StaffGrantBody> {
    return await this.service.withdraw(request.principal, id, request.requestId ?? null);
  }

  @Post(":grant_id/end")
  @HttpCode(HttpStatus.OK)
  // Giving access up must not starve behind ordinary writes.
  @ConsoleRateLimit("incidentControl")
  async end(@Req() request: AuthedRequest, @Param("grant_id", ParseUUIDPipe) id: string): Promise<StaffGrantBody> {
    return await this.service.end(request.principal, id, request.requestId ?? null);
  }
}
