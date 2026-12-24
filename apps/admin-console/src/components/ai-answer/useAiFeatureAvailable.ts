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

/** The features the entitlements view says are `available`. Anything else is no. */
function availableFeatures(view: unknown): string[] {
  const features = (view as { features?: unknown } | null | undefined)?.features;
  if (!Array.isArray(features)) return [];
  return features.flatMap((f: FeatureRow | null) =>
    f?.availability === "available" && typeof f.featureId === "string" ? [f.featureId] : [],
  );
}

const NONE: readonly string[] = [];

/**
 * Every AI feature the server says is available for the tenant, in one read. Under the
 * `ai-entitlements` tenant prefix of the AI plan read, so one invalidation of a tenant's entitlements
 * reaches every panel. `keyName` names this reader's query under that prefix.
 */
export function useAiFeaturesAvailable(
  tenantId: string | null,
  ask: boolean,
  keyName: string,
): readonly string[] {
  const query = useQuery<readonly string[]>({
    queryKey: ["ai-entitlements", tenantId ?? "", keyName] as const,
    queryFn: async () => {
      try {
        const res = await consoleGetTenantAiEntitlements(tenantId ?? "");
        return res.status === 200 ? availableFeatures(res.data) : NONE;
      } catch {
        return NONE;
      }
    },
    enabled: ask && tenantId !== null,
    retry: false,
  });
  return query.data ?? NONE;
}

/** Whether one feature is available: what a panel of one Ask needs. */
export function useAiFeatureAvailable(
  tenantId: string | null,
  ask: boolean,
  featureId: string,
  keyName: string,
): boolean {
  return useAiFeaturesAvailable(tenantId, ask, keyName).includes(featureId);
}
