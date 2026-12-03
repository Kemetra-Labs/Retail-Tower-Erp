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
import { Injectable } from "@nestjs/common";

import type { ResolvedContext } from "../../context";
import { Tier0CallerScope } from "../tier0/scope";
import { MCX_ROLES, type McxRole } from "./mcx.constants";

@Injectable()
export class ManagerCatalogScope {
  constructor(private readonly caller: Tier0CallerScope) {}

  /** Throws the 404; otherwise the context the Gateway and the reads run with, and the caller's role. */
  assertAllowed(ctx: ResolvedContext, tenantId: string, storeIds: readonly string[]): Promise<{ readonly ctx: ResolvedContext; readonly role: McxRole }> {
    return this.caller.assertAllowed(ctx, tenantId, storeIds, MCX_ROLES);
  }
}
