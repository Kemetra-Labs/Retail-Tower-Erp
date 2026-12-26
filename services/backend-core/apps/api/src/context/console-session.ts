import { UnauthorizedException } from "@nestjs/common";

import type { TenantContextRequest, ResolvedContext } from "./types";

/** The session tenant and the context whose role and store scope bound a Console call; else 401. */
export function consoleSession(request: TenantContextRequest): { tenantId: string; context: ResolvedContext } {
  const ctx = request.context;
  if (!ctx || ctx.tenantId === null) throw new UnauthorizedException("Unauthorized");
  return { tenantId: ctx.tenantId, context: ctx };
}
