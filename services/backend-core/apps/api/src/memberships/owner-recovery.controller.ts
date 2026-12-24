/**
 * Staff's side of `owner-recovery.openapi.yaml` (RTV-58). Human cookie session only; the platform-admin
 * check is the service's. The tenant comes from the path; no active tenant is needed.
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req, UseGuards } from "@nestjs/common";

import { SessionOnlyAdminGuard, type AuthedRequest } from "../auth";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../console-rate-limit";
import type { OwnerRecoveryBody } from "../platform-support-sessions";
import { StartOwnerRecoverySchema, type StartOwnerRecoveryInput } from "./owner-recovery.dto";
import { OwnerRecoveryService } from "./owner-recovery.service";

@Controller("api/v1/platform/tenants/:tenant_id/owner-recoveries")
@UseGuards(SessionOnlyAdminGuard)
export class OwnerRecoveryController {
  constructor(private readonly service: OwnerRecoveryService) {}

  @Get()
  async list(
    @Req() request: AuthedRequest,
    @Param("tenant_id", ParseUUIDPipe) tenantId: string,
  ): ReturnType<OwnerRecoveryService["list"]> {
    return await this.service.list(request.principal, tenantId, request.requestId ?? null);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ConsoleRateLimit("onboarding")
  async start(
    @Req() request: AuthedRequest,
    @Param("tenant_id", ParseUUIDPipe) tenantId: string,
    @Body(new ZodValidationPipe(StartOwnerRecoverySchema)) body: StartOwnerRecoveryInput,
  ): Promise<OwnerRecoveryBody> {
    return await this.service.start(request.principal, tenantId, body, request.requestId ?? null);
  }

  @Post(":recovery_id/complete")
  @HttpCode(HttpStatus.OK)
  @ConsoleRateLimit("onboarding")
  async complete(
    @Req() request: AuthedRequest,
    @Param("tenant_id", ParseUUIDPipe) tenantId: string,
    @Param("recovery_id", ParseUUIDPipe) id: string,
  ): Promise<OwnerRecoveryBody> {
    return await this.service.complete(request.principal, tenantId, id, request.requestId ?? null);
  }

  @Post(":recovery_id/cancel")
  @HttpCode(HttpStatus.OK)
  // Stopping it must not starve behind ordinary writes.
  @ConsoleRateLimit("incidentControl")
  async cancel(
    @Req() request: AuthedRequest,
    @Param("tenant_id", ParseUUIDPipe) tenantId: string,
    @Param("recovery_id", ParseUUIDPipe) id: string,
  ): Promise<OwnerRecoveryBody> {
    return await this.service.cancel(request.principal, tenantId, id, request.requestId ?? null);
  }
}
