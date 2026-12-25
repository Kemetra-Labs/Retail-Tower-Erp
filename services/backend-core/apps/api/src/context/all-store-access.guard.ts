import { type CanActivate, type ExecutionContext, Injectable, NotFoundException } from "@nestjs/common";

import type { TenantContextRequest } from "./types";

/**
 * RTV-97 / RTV-113: a write to a company-wide record needs a caller whose access covers every store
 * (RT-131: a role never widens a membership). The active store does not narrow it. Unresolved store
 * authority is no store. The refusal is the 404 of a wrong role.
 *
 * Runs after `TenantContextGuard`; the role stays with `RolesGuard`.
 */
@Injectable()
export class AllStoreAccessGuard implements CanActivate {
  canActivate(execCtx: ExecutionContext): boolean {
    const ctx = execCtx.switchToHttp().getRequest<TenantContextRequest>().context;
    if (ctx?.isPlatformAdmin === true || ctx?.storeAccess?.kind === "all") return true;
    throw new NotFoundException({ code: "not_found", message: "Not Found" });
  }
}
