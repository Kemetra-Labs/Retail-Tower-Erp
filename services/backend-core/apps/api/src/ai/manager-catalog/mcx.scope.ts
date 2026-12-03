/**
 * RT-1689 — the store-scope refusal the contract places BEFORE the Gateway (owner decision RT-1538,
 * the Manager Sales rule, `../manager-sales/msx.scope.ts`), and the caller's role, which selects the
 * sources it may read (amendment §1, §8 case 5):
 *
 *   - any `storeIds` entry outside the caller's scope, or unknown / deleted in the tenant, is the
 *     non-disclosing 404 for the WHOLE request (refuse, never narrow), with nothing read and nothing
 *     reserved; an empty list (every store of the scope) needs tenant-wide authority;
 *   - the role comes from the session's membership, never from the body.
 *
 * The Gateway re-checks the store rule (`resolveStoreScope`) and every read re-checks it again in SQL
 * (RLS), so this refusal is never the only line.
 */
import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool } from "pg";

import { MembershipRepository, findCallerRoleCode, type ResolvedContext } from "../../context";
import { PG_POOL } from "../../database";
import { ManagerSalesScope, NOT_FOUND_BODY } from "../manager-sales/msx.scope";
import { MCX_ROLES, type McxRole } from "./mcx.constants";

@Injectable()
export class ManagerCatalogScope {
  constructor(
    private readonly scope: ManagerSalesScope,
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  /** Throws the 404; otherwise the context the Gateway and the reads run with, and the caller's role. */
  async assertAllowed(ctx: ResolvedContext, tenantId: string, storeIds: readonly string[]): Promise<{ readonly ctx: ResolvedContext; readonly role: McxRole }> {
    const effective = await this.scope.assertAllowed(ctx, tenantId, storeIds, { maxStores: null });
    const role = await runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, (client) =>
      findCallerRoleCode(this.memberships, client, { tenantId, context: ctx }),
    );
    // The route's role gate already admitted only these; anything else is the same 404.
    if (role === null || !(MCX_ROLES as readonly string[]).includes(role)) throw new NotFoundException(NOT_FOUND_BODY);
    return { ctx: effective, role: role as McxRole };
  }
}
