/**
 * RT-1849: the stores an Ask panel offers (as the scope menu lists them) and whether the caller's
 * store access is tenant-wide, shared by the Manager Sales and Shift & Cash panels. Null until the
 * store directory has loaded.
 */
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { type ScopeStore, scopeMenuStores } from "@/shell/scope-stores";
import { useStoreDirectory } from "../useShiftCloses";

export function useAskScope(
  tenantId: string,
): { stores: Array<ScopeStore & { timezone?: string | null }>; tenantWide: boolean } | null {
  const { context } = useActiveContextValue();
  const directory = useStoreDirectory(tenantId);
  if (!directory.ready) return null;
  const membership = context?.memberships?.find((m) => m.tenant_id === tenantId);
  return {
    stores: scopeMenuStores(directory.stores, membership, null),
    tenantWide: membership?.store_access_kind !== "specific",
  };
}
