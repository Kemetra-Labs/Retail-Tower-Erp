import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { storeAccessOf } from "@/context/effectiveRole";

/**
 * The caller's store access in the active tenant ("all" or specific stores), from the context and
 * the active membership. One place for it, so the Today row and the Stock Counts view that mirror the
 * same D4 gate (all-store access) cannot read it two ways.
 */
export function useStoreAccess(): ReturnType<typeof storeAccessOf> {
  const { context } = useActiveContextValue();
  const membership = context?.memberships?.find((m) => m.tenant_id === context.active_tenant?.id);
  return storeAccessOf(context, membership);
}

/**
 * RTV-120: a member limited to some stores reads company-wide settings but cannot change them
 * (Backend-Core `AllStoreAccessGuard`, RTV-97). A rendering choice only; the server decides.
 */
export function useStoreLimited(): boolean {
  return useStoreAccess() === "specific";
}
