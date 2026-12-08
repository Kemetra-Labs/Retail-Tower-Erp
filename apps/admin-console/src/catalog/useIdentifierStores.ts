/**
 * RT-769 the stores an identifier can be scoped to (split out of useIdentifierWrites by RT-1741, so
 * the write hooks can live in catalog-core: this reads the shell's scope rule, which catalog-core may
 * not import).
 */
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { type ScopeMembership, scopeMenuStores } from "@/shell/scope-stores";
import { useStoreList } from "@/stores/useStoreQueries";

export interface ScopeStoreOption {
  id: string;
  name: string | null;
}

/**
 * The stores an identifier can be scoped to: the caller's own roster, narrowed
 * by their membership grant (the scope menu's rule, RT-354). Read only while
 * the add drawer is open. A roster that fails to load reads as empty, so only
 * the tenant-wide scope is offered: nothing is invented, and the server still
 * refuses a store outside the caller's scope (non-disclosing 404).
 */
export function useIdentifierStores(tenantId: string | null, enabled: boolean): ScopeStoreOption[] {
  const { context } = useActiveContextValue();
  const { result } = useStoreList(enabled ? tenantId : null);
  const rows = result?.kind === "rows" && Array.isArray(result.rows) ? result.rows : [];
  const membership = context?.memberships?.find((m) => m.tenant_id === tenantId) as
    | ScopeMembership
    | undefined;
  return scopeMenuStores(rows, membership, context?.active_store ?? null).map((s) => ({
    id: s.id,
    name: s.name ?? null,
  }));
}
