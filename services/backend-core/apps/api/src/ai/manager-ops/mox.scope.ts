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
 * re-checks it again in SQL, so this refusal is never the only line. It is the Manager Sales rule
 * (`ManagerSalesScope`) on a single store, without the 500-store bound (no per-store aggregate).
 */
import { Injectable } from "@nestjs/common";

import type { ResolvedContext } from "../../context";
import { ManagerSalesScope } from "../manager-sales/msx.scope";

@Injectable()
export class ManagerOpsScope {
  constructor(private readonly scope: ManagerSalesScope) {}

  /** Throws the 404; otherwise returns the context the Gateway and the reads run with. */
  async assertAllowed(ctx: ResolvedContext, tenantId: string, storeId: string | null): Promise<ResolvedContext> {
    return await this.scope.assertAllowed(ctx, tenantId, storeId === null ? [] : [storeId], { maxStores: null });
  }
}
