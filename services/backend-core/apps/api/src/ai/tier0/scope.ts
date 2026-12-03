/**
 * RT-1696 — the caller check that Manager Catalog and Manager Shift share, BEFORE the Gateway: the
 * store-scope refusal (owner decision RT-1538, the Manager Sales rule `../manager-sales/msx.scope.ts`:
 * refuse, never narrow; no store-count bound), then the caller's role from the session's membership
 * (never the body). A role outside the feature's roles is the same non-disclosing 404 as a store.
 */
import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool } from "pg";

import { MembershipRepository, findCallerRoleCode, type ResolvedContext } from "../../context";
import { PG_POOL } from "../../database";
import { ManagerSalesScope, NOT_FOUND_BODY } from "../manager-sales/msx.scope";

@Injectable()
export class Tier0CallerScope {
  constructor(
    private readonly scope: ManagerSalesScope,
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  /** Throws the 404; otherwise the context the Gateway and the reads run with, and the caller's role. */
  async assertAllowed<R extends string>(
    ctx: ResolvedContext,
    tenantId: string,
    storeIds: readonly string[],
    roles: readonly R[],
  ): Promise<{ readonly ctx: ResolvedContext; readonly role: R }> {
    const effective = await this.scope.assertAllowed(ctx, tenantId, storeIds, { maxStores: null });
    const role = await runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, (client) =>
      findCallerRoleCode(this.memberships, client, { tenantId, context: ctx }),
    );
    // The route's role gate already admitted only these; anything else is the same 404.
    if (role === null || !(roles as readonly string[]).includes(role)) throw new NotFoundException(NOT_FOUND_BODY);
    return { ctx: effective, role: role as R };
  }
}
