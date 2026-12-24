/**
 * RTV-83 (`morning-briefing.openapi.yaml`): the signed-in member's own morning summary email.
 *
 *   GET /api/v1/morning-briefing/email  consoleGetMorningBriefingEmail
 *   PUT /api/v1/morning-briefing/email  consoleSetMorningBriefingEmail
 *
 * Human `cookieAuth` session only. The member is always the session's own user: no request value
 * names a user or a tenant.
 */
import {
  Body,
  Controller,
  Get,
  Header,
  NotFoundException,
  Put,
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";

import { annotateAudit, Auditable } from "../audit";
import { SessionOnlyAdminGuard } from "../auth";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../console-rate-limit";
import { TenantContextGuard, type TenantContextRequest } from "../context";
import {
  MorningBriefingService,
  NotABriefingRecipientError,
  type BriefingEmailPreference,
} from "./morning-briefing.service";

const PATH = "api/v1/morning-briefing/email";

const PreferenceSchema = z.object({ enabled: z.boolean(), locale: z.enum(["en", "ar"]) }).strict();

type PreferenceBody = z.infer<typeof PreferenceSchema>;

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard)
export class MorningBriefingController {
  constructor(private readonly service: MorningBriefingService) {}

  @Get(PATH)
  @Header("Cache-Control", "no-store")
  @ConsoleRateLimit("cheapRead")
  read(@Req() request: TenantContextRequest): Promise<BriefingEmailPreference> {
    return refused(() => this.service.read(self(request)));
  }

  @Put(PATH)
  @Header("Cache-Control", "no-store")
  @Auditable("morning_briefing.email_preference_set")
  @ConsoleRateLimit("write")
  async write(
    @Req() request: TenantContextRequest,
    @Body(new ZodValidationPipe(PreferenceSchema)) body: PreferenceBody,
  ): Promise<BriefingEmailPreference> {
    const saved = await refused(() => this.service.write(self(request), body));
    annotateAudit(request, { enabled: body.enabled, locale: body.locale });
    return saved;
  }
}

function self(request: TenantContextRequest): { tenantId: string; userId: string } {
  const ctx = request.context;
  if (!ctx || ctx.tenantId === null || ctx.userId === null) throw new UnauthorizedException("Unauthorized");
  return { tenantId: ctx.tenantId, userId: ctx.userId };
}

async function refused<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof NotABriefingRecipientError) throw new NotFoundException({ code: "not_found", message: "Not Found" });
    throw err;
  }
}
