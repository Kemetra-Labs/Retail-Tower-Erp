/**
 * RT-1849: whether the server says an AI Ask/Explain feature is available for the active tenant
 * (extracted from the Manager Sales panel, RT-1641, unchanged).
 *
 * One read of the existing AI entitlements operation (RT-662). The answer already folds in the
 * system kill switch, the tenant's entitlement and the owner's opt-out. It is asked only when the
 * role gate already allows the panel (`ask`), so other roles send nothing. Any refusal, unexpected
 * body or network failure is "not available": every panel is OPTIONAL_DEGRADE (RT-1526 §4.2).
 */
import { consoleGetTenantAiEntitlements } from "@/lib/ai-entitlements-queries";
import { useQuery } from "@tanstack/react-query";

/** One feature row of either entitlements view (full or minimal): only these two fields are read. */
interface FeatureRow {
  featureId?: unknown;
  availability?: unknown;
}

/** Whether the entitlements view says the feature is `available`. Anything else is no. */
function isAiFeatureAvailable(view: unknown, featureId: string): boolean {
  const features = (view as { features?: unknown } | null | undefined)?.features;
  if (!Array.isArray(features)) return false;
  return features.some(
    (f: FeatureRow | null) => f?.featureId === featureId && f?.availability === "available",
  );
}

/**
 * Under the `ai-entitlements` tenant prefix of the AI plan read, so one invalidation of a tenant's
 * entitlements reaches every panel. `keyName` names this panel's query under that prefix.
 */
export function useAiFeatureAvailable(
  tenantId: string | null,
  ask: boolean,
  featureId: string,
  keyName: string,
): boolean {
  const query = useQuery<boolean>({
    queryKey: ["ai-entitlements", tenantId ?? "", keyName] as const,
    queryFn: async () => {
      try {
        const res = await consoleGetTenantAiEntitlements(tenantId ?? "");
        return res.status === 200 && isAiFeatureAvailable(res.data, featureId);
      } catch {
        return false;
      }
    },
    enabled: ask && tenantId !== null,
    retry: false,
  });
  return query.data === true;
}
