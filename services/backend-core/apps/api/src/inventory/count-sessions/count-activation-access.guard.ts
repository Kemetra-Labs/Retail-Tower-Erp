/**
 * CountActivationAccessGuard — the store-authority gate of `setCountSessionsSetting`
 * (RT-1730, owner decision 2026-12-06 on RT-1724, revised D4).
 *
 * The Count Session switch is tenant-wide: switching it on or off changes every store of the tenant. So the
 * write is admitted only for callers whose authority already covers every store:
 *
 *   - a platform admin (`TenantContextGuard` resolves them tenant-wide);
 *   - a member whose membership has ALL-store access (`ctx.storeAccess.kind === 'all'`, the membership's own
 *     authority, not the session's active store) — with `RolesGuard` before it, an `owner` or a `tenant_admin`.
 *     The same store semantics as `AuditStoreAccessGuard` (RT-1720) and `ForceActionAccessGuard`.
 *
 * Everything else is 403 `forbidden` with `RolesGuard`'s body for this route (`denyAs: 403`, "Insufficient
 * role."), the response the contract already documents: an owner or tenant_admin limited to specific stores, and
 * a caller whose store authority is unresolved (a bearer-token context carries no `storeAccess`;
 * `ResolvedContext` requires treating that as no store, never as tenant-wide). The refusal runs before body
 * validation, before the readiness evaluation and before any write, so a refused caller never sees a
 * `count_sessions_readiness_unmet` body.
 *
 * Runs AFTER `DashboardAuthGuard`, `TenantContextGuard` and `RolesGuard`. Pure: reads only `request.context`.
 */
import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

import type { TenantContextRequest } from '../../context';

@Injectable()
export class CountActivationAccessGuard implements CanActivate {
  canActivate(execCtx: ExecutionContext): boolean {
    const ctx = execCtx.switchToHttp().getRequest<TenantContextRequest>().context;
    if (ctx === undefined || ctx.tenantId === null) throw new UnauthorizedException('Unauthorized');
    if (ctx.isPlatformAdmin) return true;
    if (ctx.storeAccess?.kind === 'all') return true;
    throw new ForbiddenException('Insufficient role.');
  }
}
