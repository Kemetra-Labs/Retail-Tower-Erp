/**
 * AiOperatorAuthGuard — the `ai_operator` principal (RT-1700, RT-1645 §3.3, §7, §8; contract
 * `pos-cashier-ai-sessions.openapi.yaml` `AiSessionToken` and `AiSessionInvalid`).
 *
 * Mounted ONLY on POS cashier AI routes (`/api/pos/v1/ai/cashier-*`), always AFTER `PosDeviceAuthGuard`:
 *
 *   @DeviceBearer()
 *   @UseGuards(PosDeviceAuthGuard, AiOperatorAuthGuard)
 *
 * The device bearer alone never reaches AI, and the AI token alone is a 401 at the device guard. This guard reads
 * `X-RT-AI-Session`, and on EVERY call re-checks live the session, its admission, the cashier's eligibility and
 * suspension (the device itself was just re-checked by `PosDeviceAuthGuard`). A failure ends the session with its
 * `end_reason` and answers 401 `ai_session_invalid` with only `ai_session_state` (`expired` or `ended`). On success it
 * replaces the device context with the `ai_operator` context: the cashier, the device's tenant and exactly the
 * device's store. `AuthGuard` never produces this principal, so no other route accepts it.
 *
 * The raw token is never logged, stored or echoed: only its SHA-256 is compared.
 */
import { Inject, Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from "@nestjs/common";

import type { TenantContextRequest } from "../../context";
import { CASHIER_AI_SESSIONS, CashierAiSessionsService, deviceScopeOf } from "../../pos-cashier-admissions";
import { aiOperatorContext } from "./cashier-ai-sessions.gate";

export const AI_SESSION_HEADER = "x-rt-ai-session";

function invalid(state: "expired" | "ended"): UnauthorizedException {
  return new UnauthorizedException({ code: "ai_session_invalid", message: "Unauthorized", ai_session_state: state });
}

@Injectable()
export class AiOperatorAuthGuard implements CanActivate {
  constructor(@Inject(CASHIER_AI_SESSIONS) private readonly sessions: CashierAiSessionsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<TenantContextRequest>();
    // Only a device principal that `PosDeviceAuthGuard` resolved; anything else is a generic 401.
    if (request.context?.source !== "token") throw new UnauthorizedException("Unauthorized");
    const scope = deviceScopeOf(request);
    const header = request.headers[AI_SESSION_HEADER];
    if (typeof header !== "string") throw invalid("ended");
    const outcome = await this.sessions.verify(scope, header, request.requestId ?? null);
    if (outcome.kind === "invalid") throw invalid(outcome.state);
    const { aiSessionId, ...cashier } = outcome.operator;
    request.context = aiOperatorContext(cashier, aiSessionId);
    return true;
  }
}
