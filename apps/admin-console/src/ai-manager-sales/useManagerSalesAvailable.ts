/**
 * RT-1641: whether the server says the Manager Sales feature is available for the active tenant.
 *
 * One read of the existing AI entitlements operation (`consoleGetTenantAiEntitlements`, RT-662),
 * through the hook every Ask panel shares (RT-1849). It is asked only when the role gate already
 * allows the panel (`ask`), so other roles send nothing. Any refusal, unexpected body or network
 * failure is "not available": the panel is OPTIONAL_DEGRADE (RT-1526 §4.2).
 */
import { useAiFeatureAvailable } from "@/components/ai-answer/useAiFeatureAvailable";
import { MANAGER_SALES_FEATURE_ID } from "./managerSalesAccess";

export function useManagerSalesAvailable(tenantId: string | null, ask: boolean): boolean {
  return useAiFeatureAvailable(
    tenantId,
    ask,
    MANAGER_SALES_FEATURE_ID,
    "manager-sales-availability",
  );
}
