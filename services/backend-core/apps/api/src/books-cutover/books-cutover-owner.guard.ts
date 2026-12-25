/**
 * The owner gate of `consoleSubmitBooksCutoverBatch` (RT-1702, `WriteForbidden`) and `consoleSetBooksStart` (RTV-81). Runs after `RolesGuard`
 * (`@Roles("owner", "tenant_admin")`): an owner (or a session platform admin acting for the session's tenant, RT-1470)
 * is admitted, a tenant_admin is 403 `owner_required` (they read the cutover, only the owner changes it),
 * anyone else the non-disclosing 404. The role is read in the caller's own tenant context (RLS).
 */
import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool } from "pg";

import { MembershipRepository, type TenantContextRequest } from "../context";
import { PG_POOL } from "../database";
import { BOOKS_CUTOVER_NOT_FOUND } from "./books-cutover.gate";

const OWNER_REQUIRED = { code: "owner_required", message: "Only the tenant owner can change how the books start." } as const;

@Injectable()
export class BooksCutoverOwnerGuard implements CanActivate {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  async canActivate(execCtx: ExecutionContext): Promise<boolean> {
    const ctx = execCtx.switchToHttp().getRequest<TenantContextRequest>().context;
    if (!ctx?.userId || !ctx.tenantId) throw new UnauthorizedException("Unauthorized");
    if (ctx.isPlatformAdmin) return true;
    const { userId, tenantId } = ctx;
    const role = await runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, (client) =>
      this.memberships.findRoleCodeForUserInTenant(userId, tenantId, client),
    );
    if (role === "owner") return true;
    if (role === "tenant_admin") throw new ForbiddenException(OWNER_REQUIRED);
    throw new NotFoundException(BOOKS_CUTOVER_NOT_FOUND);
  }
}
