/**
 * The owner gate of `consolePublishTenantVatSetting` — RT-1694 (`tenant-vat-setting.openapi.yaml` 1.0.0-draft,
 * `WriteForbidden`). Runs after `RolesGuard` (`@Roles("owner", "tenant_admin")`), as `StoreDeletionOwnerGuard` does:
 *
 *   platform admin  -> admitted (RT-1470: a session platform admin acts for the session's active tenant);
 *   owner           -> admitted;
 *   tenant_admin    -> 403 `owner_required` (they read the switch, only the owner changes it);
 *   anything else   -> the non-disclosing 404.
 *
 * The role is read in the caller's own tenant context (RLS on memberships and roles).
 */
import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import type { Pool } from "pg";

import { runWithTenantContext } from "@data-pulse-2/db";

import { PG_POOL } from "../database";
import { MembershipRepository, type TenantContextRequest } from "../context";

export const VAT_NOT_FOUND = { code: "not_found", message: "Not Found" } as const;

@Injectable()
export class VatSettingOwnerGuard implements CanActivate {
  constructor(
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
    @Optional() @Inject(PG_POOL) private readonly pool?: Pool,
  ) {}

  async canActivate(execCtx: ExecutionContext): Promise<boolean> {
    const request = execCtx.switchToHttp().getRequest<TenantContextRequest>();
    const ctx = request.context;
    if (!ctx || ctx.tenantId === null || ctx.userId === null) throw new UnauthorizedException("Unauthorized");
    if (ctx.isPlatformAdmin) return true;
    const tenantId = ctx.tenantId;
    const userId = ctx.userId;
    const role = this.pool
      ? await runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, (client) =>
          this.memberships.findRoleCodeForUserInTenant(userId, tenantId, client),
        )
      : await this.memberships.findRoleCodeForUserInTenant(userId, tenantId);
    if (role === "owner") return true;
    if (role === "tenant_admin") {
      throw new ForbiddenException({
        code: "owner_required",
        message: "Only the tenant owner can change the VAT registration.",
      });
    }
    throw new NotFoundException(VAT_NOT_FOUND);
  }
}
