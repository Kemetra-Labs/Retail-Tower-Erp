/**
 * RT-1696 — the store-scope refusal the contract places BEFORE the Gateway (owner decision RT-1538,
 * the Manager Sales rule, `../manager-sales/msx.scope.ts`), the caller's role, and whether the caller
 * may read open shifts:
 *
 *   - any `storeIds` entry outside the caller's scope, or unknown / deleted in the tenant, is the
 *     non-disclosing 404 for the WHOLE request (refuse, never narrow), with nothing read and nothing
 *     reserved; an empty list (every store of the scope) needs tenant-wide authority;
 *   - the role comes from the session's membership, never from the body;
 *   - open shifts (T-S5, T-S6) need the open-shift reads' own gate: owner or tenant_admin WITH
 *     all-store access (`ForceActionAccessGuard`). Anyone else gets the refusal
 *     `open_shifts_not_available_for_role` from the match, before any read (SG-5, O-S3).
 *
 * The Gateway re-checks the store rule (`resolveStoreScope`) and every read re-checks it again in SQL
 * (RLS), so this refusal is never the only line.
 */
import { Injectable } from "@nestjs/common";

import type { ResolvedContext } from "../../context";
import { Tier0CallerScope } from "../tier0/scope";
import { MSH_ROLES, type MshRole } from "./msh.constants";

const OPEN_SHIFT_ROLES: ReadonlySet<MshRole> = new Set(["owner", "tenant_admin"]);

export interface ShiftCaller {
  readonly ctx: ResolvedContext;
  readonly role: MshRole;
  readonly openShiftsAllowed: boolean;
}

@Injectable()
export class ManagerShiftScope {
  constructor(private readonly caller: Tier0CallerScope) {}

  /** Throws the 404; otherwise the context the Gateway and the reads run with, the role and the open-shift authority. */
  async assertAllowed(ctx: ResolvedContext, tenantId: string, storeIds: readonly string[]): Promise<ShiftCaller> {
    const allowed = await this.caller.assertAllowed(ctx, tenantId, storeIds, MSH_ROLES);
    // The open-shift reads' own gate (`ForceActionAccessGuard`): the membership's all-store access.
    return { ...allowed, openShiftsAllowed: OPEN_SHIFT_ROLES.has(allowed.role) && ctx.storeAccess?.kind === "all" };
  }
}
