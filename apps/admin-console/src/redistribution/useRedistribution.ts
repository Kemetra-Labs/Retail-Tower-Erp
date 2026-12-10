import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { roleCodeOf, storeAccessOf } from "@/context/effectiveRole";
import { canReadRedistribution, canUseRedistribution } from "@/lib/redistributionLogic";
import type { ScopeMembership } from "@/shell/scope-stores";

/**
 * RT-1758: the reads and commands moved to `@/lib/useRedistribution`; this stays because it reads
 * `@/shell`. The active tenant and this user's access there. `roleAllowed`: owner or tenant_admin (any other role
 * gets NoAccess). `allowed`: also every store in scope; a store-scoped owner or tenant_admin gets the
 * same non-disclosing "not available" view as a tenant with the feature off, and nothing is requested.
 */
export function useRedistributionScope(): {
  tenantId: string | null;
  roleAllowed: boolean;
  allowed: boolean;
} {
  const { context } = useActiveContextValue();
  const tenantId = context?.active_tenant?.id ?? null;
  const own = context?.memberships?.find((m) => m.tenant_id === tenantId);
  const access = storeAccessOf(context, own as ScopeMembership | undefined);
  const role = roleCodeOf(context);
  return {
    tenantId,
    roleAllowed: canReadRedistribution(role),
    allowed: canUseRedistribution(role, access),
  };
}
