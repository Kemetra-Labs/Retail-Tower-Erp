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
import { type CanActivate, type ExecutionContext, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import type { Pool } from "pg";

import { runWithTenantContext } from "@data-pulse-2/db";

import { PG_POOL } from "../database";
import { MembershipRepository, type TenantContextRequest } from "../context";

export const VAT_NOT_FOUND = { code: "not_found", message: "Not Found" } as const;

const OWNER_REQUIRED = {
  code: "owner_required",
  message: "Only the tenant owner can change the VAT registration.",
} as const;

/** Owner admitted; tenant_admin 403; any other role (or none) the non-disclosing 404. */
function admitByRole(role: string | null): true {
  switch (role) {
    case "owner":
      return true;
    case "tenant_admin":
      throw new ForbiddenException(OWNER_REQUIRED);
    default:
      throw new NotFoundException(VAT_NOT_FOUND);
  }
}

@Injectable()
export class VatSettingOwnerGuard implements CanActivate {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  async canActivate(execCtx: ExecutionContext): Promise<boolean> {
    const { context } = execCtx.switchToHttp().getRequest<TenantContextRequest>();
    const userId = context?.userId ?? null;
    const tenantId = context?.tenantId ?? null;
    if (userId === null || tenantId === null) throw new UnauthorizedException("Unauthorized");
    if (context?.isPlatformAdmin) return true;
    const role = await runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, (client) =>
      this.memberships.findRoleCodeForUserInTenant(userId, tenantId, client),
    );
    return admitByRole(role);
  }
}
