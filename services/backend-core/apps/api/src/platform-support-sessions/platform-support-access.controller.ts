/**
 * Staff side of `support-access.openapi.yaml` (RTV-58): ask a shop's owner for
 * access, enter in an emergency and report it, list, withdraw and end the caller's own. Human cookie session only;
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
import type { GrantPage, StaffGrantBody } from "./support-access.bodies";
import {
  ListOwnSupportAccessSchema,
  ReportEmergencySchema,
  RequestSupportAccessSchema,
  StartEmergencySchema,
  type ListOwnSupportAccessQuery,
  type ReportEmergencyInput,
  type RequestSupportAccessInput,
  type StartEmergencyInput,
} from "./support-access.dto";
import { SupportAccessService } from "./support-access.service";
import { SupportEmergencyService } from "./support-emergency.service";

@Controller("api/v1/platform/support-access")
@UseGuards(SessionOnlyAdminGuard)
export class PlatformSupportAccessController {
  constructor(
    private readonly service: SupportAccessService,
    private readonly emergency: SupportEmergencyService,
  ) {}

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

  @Post("emergency")
  @HttpCode(HttpStatus.CREATED)
  // A shop that cannot sell must not wait behind ordinary writes.
  @ConsoleRateLimit("incidentControl")
  async startEmergency(
    @Req() request: AuthedRequest,
    @Body(new ZodValidationPipe(StartEmergencySchema)) body: StartEmergencyInput,
  ): Promise<StaffGrantBody> {
    return await this.emergency.start(request.principal, body, request.requestId ?? null);
  }

  @Post(":grant_id/report")
  @HttpCode(HttpStatus.OK)
  async report(
    @Req() request: AuthedRequest,
    @Param("grant_id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ReportEmergencySchema)) body: ReportEmergencyInput,
  ): Promise<StaffGrantBody> {
    return await this.emergency.report(request.principal, id, body.report, request.requestId ?? null);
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
