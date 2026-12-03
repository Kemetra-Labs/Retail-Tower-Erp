/**
 * RT-1641: whether the server says the Manager Sales feature is available for the active tenant.
 *
 * One read of the existing AI entitlements operation (RT-662, through its typed wrapper; the
 * server picks the full or minimal view from the caller's role and both carry per-feature
 * availability). It is asked only when the role gate already allows the panel (`ask`), so other
 * roles send nothing. Any refusal, unexpected body or network failure is "not available": the
 * panel is OPTIONAL_DEGRADE (RT-1526 §4.2) and the page around it is unaffected.
 */
import { consoleGetTenantAiEntitlements } from "@/lib/ai-entitlements-queries";
import { useQuery } from "@tanstack/react-query";
import { isManagerSalesAvailable } from "./managerSalesAccess";

// Under the same `ai-entitlements` tenant prefix as the AI plan read (`useAiPlan`), so one
// invalidation of a tenant's entitlements reaches both. The app's query defaults apply
// (30 s staleTime, no refetch on window focus).
const managerSalesAvailabilityKey = (tenantId: string) =>
  ["ai-entitlements", tenantId, "manager-sales-availability"] as const;

async function readAvailability(tenantId: string): Promise<boolean> {
  try {
    const res = await consoleGetTenantAiEntitlements(tenantId);
    return res.status === 200 && isManagerSalesAvailable(res.data);
  } catch {
    return false;
  }
}

export function useManagerSalesAvailable(tenantId: string | null, ask: boolean): boolean {
  const query = useQuery<boolean>({
    queryKey: managerSalesAvailabilityKey(tenantId ?? ""),
    queryFn: () => readAvailability(tenantId ?? ""),
    enabled: ask && tenantId !== null,
    retry: false,
  });
  return query.data === true;
}
