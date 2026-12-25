import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { roleCodeOf } from "@/context/effectiveRole";
import { usePayerStores } from "@/payers/usePayerStores";

// The classic tabs import the shared purchasing hooks through here (RT-1759 moved them to `lib`).
export {
  ANSWER_LIMIT_MS,
  type PagedList,
  type ReadError,
  purchasingKeys,
  useFormErrors,
  usePagedList,
  usePurchasingWrite,
  useRefreshWhile,
  useUnclearWrite,
  type WriteState,
} from "@/lib/usePurchasing";

/**
 * RT-1693 the classic purchasing pages' scope: the active tenant, role and store, and the caller's
 * stores. The shared reads and writes live in `@/lib/usePurchasing` (RT-1759); this stays here
 * because it reads `@/payers/usePayerStores`.
 */
export interface PurchasingScope {
  tenantId: string | null;
  tenantName: string;
  userId: string | null;
  role: string | null;
  /** The shell's active store, when one is chosen. */
  activeStoreId: string | null;
  stores: { id: string; name?: string }[];
}

export function usePurchasingScope(): PurchasingScope {
  const { context } = useActiveContextValue();
  const tenant = context?.active_tenant ?? null;
  const role = roleCodeOf(context) ?? null;
  const stores = usePayerStores(tenant?.id ?? null, Boolean(tenant?.id));
  return {
    tenantId: tenant?.id ?? null,
    tenantName: tenant?.name ?? tenant?.id ?? "",
    userId: context?.user?.id ?? null,
    role,
    activeStoreId: context?.active_store?.id ?? null,
    stores,
  };
}
