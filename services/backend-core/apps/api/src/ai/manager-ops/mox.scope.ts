/**
 * RT-1667 — the store-scope refusal the contract places BEFORE the Gateway (owner decision RT-1538,
 * the same rule as Manager Sales, `../manager-sales/msx.scope.ts`):
 *
 *   - a `storeId` outside the caller's scope, or unknown / deleted in the tenant, is the
 *     non-disclosing 404, with nothing read and nothing reserved;
 *   - `storeId: null` (every store of the caller's scope) needs tenant-wide authority; a `specific`
 *     membership is the same 404.
 *
 * The scope is role-aware as on the operator reads (`readScope`): an owner or tenant_admin is not
 * narrowed by the session's ACTIVE store, so their context goes on with `storeId: null`; a `specific`
 * membership stays specific. The Gateway re-checks the same rule (`resolveStoreScope`) and every read
 * re-checks it again in SQL, so this refusal is never the only line.
 */
import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool } from "pg";

import { MembershipRepository, findCallerRoleCode, resolveStoreScope, type ResolvedContext } from "../../context";
import { PG_POOL } from "../../database";
import { liveStoreIdsAfter } from "../../stores";
import { NOT_FOUND_BODY } from "../manager-sales/msx.scope";

const TENANT_WIDE_ROLES: ReadonlySet<string> = new Set(["owner", "tenant_admin"]);

@Injectable()
export class ManagerOpsScope {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  /** Throws the 404; otherwise returns the context the Gateway and the reads run with. */
  async assertAllowed(ctx: ResolvedContext, tenantId: string, storeId: string | null): Promise<ResolvedContext> {
    return await runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
      const role = await findCallerRoleCode(this.memberships, client, { tenantId, context: ctx });
      const effective: ResolvedContext = role !== null && TENANT_WIDE_ROLES.has(role) ? { ...ctx, storeId: null } : ctx;
      const scope = resolveStoreScope(effective);
      if (storeId === null) {
        if (scope.kind !== "tenant") throw new NotFoundException(NOT_FOUND_BODY);
        return effective;
      }
      if (scope.kind === "stores" && !scope.storeIds.includes(storeId)) throw new NotFoundException(NOT_FOUND_BODY);
      const live = await liveStoreIdsAfter(client, tenantId, { after: null, storeIds: [storeId], limit: 2 });
      if (live.length !== 1) throw new NotFoundException(NOT_FOUND_BODY);
      return effective;
    });
  }
}
