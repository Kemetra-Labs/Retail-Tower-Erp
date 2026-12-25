/**
 * `first-owner-invitation.openapi.yaml` (RTV-58). Human cookie session only; the
 * platform-admin check is the service's. The tenant comes from the path; no active tenant is needed.
 */
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";

import { SessionOnlyAdminGuard, type AuthedRequest } from "../auth";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../console-rate-limit";
import { FirstOwnerInvitationService, type FirstOwnerState } from "./first-owner-invitation.service";

const FirstOwnerInvitationCreateSchema = z
  .object({ email: z.string().trim().toLowerCase().max(254).email() })
  .strict();

@Controller("api/v1/platform/tenants/:tenant_id/first-owner-invitation")
@UseGuards(SessionOnlyAdminGuard)
export class FirstOwnerInvitationController {
  constructor(private readonly service: FirstOwnerInvitationService) {}

  @Get()
  async read(
    @Req() request: AuthedRequest,
    @Param("tenant_id", ParseUUIDPipe) tenantId: string,
  ): Promise<FirstOwnerState> {
    return await this.service.read(request.principal, tenantId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ConsoleRateLimit("onboarding")
  async create(
    @Req() request: AuthedRequest,
    @Param("tenant_id", ParseUUIDPipe) tenantId: string,
    @Body(new ZodValidationPipe(FirstOwnerInvitationCreateSchema)) body: z.infer<typeof FirstOwnerInvitationCreateSchema>,
  ): Promise<FirstOwnerState> {
    return await this.service.create(request.principal, tenantId, body.email, request.requestId ?? null);
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  async cancel(
    @Req() request: AuthedRequest,
    @Param("tenant_id", ParseUUIDPipe) tenantId: string,
  ): Promise<FirstOwnerState> {
    return await this.service.cancel(request.principal, tenantId, request.requestId ?? null);
  }
}
