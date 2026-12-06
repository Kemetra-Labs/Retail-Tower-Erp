/**
 * AuditStoreAccessGuard — the store-authority gate of `listAuditEvents`
 * (RT-1720, owner decision 2026-12-06: option (a), refuse with 403).
 *
 * The tenant audit log holds every store's rows, and the list query narrows
 * by tenant only (plus an optional caller-supplied `store_id`). So the read is
 * admitted only for callers whose authority already covers every store:
 *
 *   - a platform admin (`TenantContextGuard` resolves them tenant-wide);
 *   - a member whose membership has ALL-store access
 *     (`ctx.storeAccess.kind === 'all'`, the membership's own authority, not
 *     the session's active store) — with `RolesGuard` before it, an `owner`
 *     or a `tenant_admin`. The same store semantics as
 *     `ForceActionAccessGuard`.
 *
 * Everything else is 403 `forbidden` with `RolesGuard`'s body for this route
 * (`denyAs: 403`, "Insufficient role."), the response the audit contract
 * already documents: a `tenant_admin` limited to specific stores, and a
 * caller whose store authority is unresolved (a bearer-token context carries
 * no `storeAccess`; `ResolvedContext` requires treating that as no store,
 * never as tenant-wide). The refusal runs before query validation and before
 * any database read, so no filter or cursor can widen the read.
 *
 * Runs AFTER `DashboardAuthGuard`, `TenantContextGuard` and `RolesGuard`.
 * Pure: reads only `request.context`.
 */
import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";

import type { TenantContextRequest } from "../context";

@Injectable()
export class AuditStoreAccessGuard implements CanActivate {
  canActivate(execCtx: ExecutionContext): boolean {
    const ctx = execCtx.switchToHttp().getRequest<TenantContextRequest>().context;
    if (ctx === undefined || ctx.tenantId === null) throw new UnauthorizedException("Unauthorized");
    if (ctx.isPlatformAdmin) return true;
    if (ctx.storeAccess?.kind === "all") return true;
    throw new ForbiddenException("Insufficient role.");
  }
}
