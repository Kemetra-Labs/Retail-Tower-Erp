/**
 * RT-1696 — the caller check that Manager Catalog and Manager Shift share, BEFORE the Gateway: the
 * store-scope refusal (owner decision RT-1538, the Manager Sales rule `../manager-sales/msx.scope.ts`:
 * refuse, never narrow; no store-count bound), and the caller's role from the session's membership
 * (never the body), both from ONE membership read. A role outside the feature's roles is the same
 * non-disclosing 404 as a store.
 */
import { Injectable, NotFoundException } from "@nestjs/common";

import type { ResolvedContext } from "../../context";
import { ManagerSalesScope, NOT_FOUND_BODY } from "../manager-sales/msx.scope";

@Injectable()
export class Tier0CallerScope {
  constructor(private readonly scope: ManagerSalesScope) {}

  /** Throws the 404; otherwise the context the Gateway and the reads run with, and the caller's role. */
  async assertAllowed<R extends string>(
    ctx: ResolvedContext,
    tenantId: string,
    storeIds: readonly string[],
    roles: readonly R[],
  ): Promise<{ readonly ctx: ResolvedContext; readonly role: R }> {
    const { ctx: effective, role } = await this.scope.assertAllowedWithRole(ctx, tenantId, storeIds, { maxStores: null });
    // The route's role gate already admitted only these; anything else is the same 404.
    if (role === null || !(roles as readonly string[]).includes(role)) throw new NotFoundException(NOT_FOUND_BODY);
    return { ctx: effective, role: role as R };
  }
}
