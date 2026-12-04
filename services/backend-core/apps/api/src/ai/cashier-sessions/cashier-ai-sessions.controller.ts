/**
 * CashierAiSessionsController — RT-1700 (RT-1645 slice d) runtime of `pos-cashier-ai-sessions.openapi.yaml`:
 *
 *   POST /api/pos/v1/cashier-ai-sessions                     posMintCashierAiSession
 *   POST /api/pos/v1/cashier-ai-sessions/{ai_session_id}/end posEndCashierAiSession
 *
 * Auth: the role-named `device` scheme only (`@DeviceBearer()` + `PosDeviceAuthGuard`). Tenant, store and device come
 * from the device row the guard resolved, never from the request. Outcome order: the guard's 401, the Zod pipes'
 * 400, then the service's 409 / 429 / `unavailable` / 403 / `minted`. Every refusal is the generic `refused` 403
 * (plus the optional RT-1619 `admission_ended`); the cause is only in the server log and audit, under request_id.
 */
import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";

import { DeviceBearer, PosDeviceAuthGuard } from "../../auth";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import type { TenantContextRequest } from "../../context";
import { CASHIER_AI_SESSIONS, CashierAiSessionsService, deviceScopeOf, type MintOutcome } from "../../pos-cashier-admissions";
import { AiSessionIdSchema, MintRequestSchema, type MintRequestInput } from "./cashier-ai-sessions.dto";
import { CashierAiMintGate } from "./cashier-ai-sessions.gate";

type MintResponse =
  | Extract<MintOutcome, { kind: "minted" }>["body"]
  | { readonly kind: "unavailable"; readonly code: Extract<MintOutcome, { kind: "unavailable" }>["code"] };

function toResponse(outcome: MintOutcome): MintResponse {
  switch (outcome.kind) {
    case "minted":
      return outcome.body;
    case "unavailable":
      return { kind: "unavailable", code: outcome.code };
    case "refused":
      throw new ForbiddenException({
        code: "refused",
        message: "Forbidden",
        ...(outcome.admissionEnded === undefined ? {} : { admission_ended: outcome.admissionEnded }),
      });
    case "idempotency_conflict":
      throw new ConflictException({
        code: "idempotency_key_conflict",
        message: "idempotency_key was already used with a different request body",
      });
    case "rate_limited":
      throw new HttpException({ code: "rate_limited", message: "Too many requests" }, HttpStatus.TOO_MANY_REQUESTS);
  }
}

@Controller("api/pos/v1/cashier-ai-sessions")
@DeviceBearer()
@UseGuards(PosDeviceAuthGuard)
export class CashierAiSessionsController {
  constructor(
    @Inject(CASHIER_AI_SESSIONS) private readonly sessions: CashierAiSessionsService,
    private readonly gate: CashierAiMintGate,
  ) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  async mint(
    @Req() request: TenantContextRequest,
    @Body(new ZodValidationPipe(MintRequestSchema)) body: MintRequestInput,
  ): Promise<MintResponse> {
    const outcome = await this.sessions.mint(deviceScopeOf(request), body, this.gate, request.requestId ?? null);
    return toResponse(outcome);
  }

  @Post(":ai_session_id/end")
  @HttpCode(HttpStatus.OK)
  async end(
    @Req() request: TenantContextRequest,
    @Param("ai_session_id", new ZodValidationPipe(AiSessionIdSchema)) aiSessionId: string,
  ): Promise<{ readonly kind: "ended" }> {
    return await this.sessions.end(deviceScopeOf(request), aiSessionId, request.requestId ?? null);
  }
}
