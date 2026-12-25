/**
 * The two tracking reads that both the classic Recalls & holds screen and VNext Stock make, with
 * their query keys, so they share one cache (moved from `tracking/useTracking.ts` for RTV-143,
 * which re-exports them). Reads only.
 */
import { getTenantTrackingSummary } from "@/lib/tracking-queries";
import { useQuery } from "@tanstack/react-query";

export const trackingSummaryKey = (tenantId: string | null) =>
  ["tracking", tenantId, "summary"] as const;

export const safetyFindingsKey = (tenantId: string | null, activeStoreId: string | null) =>
  ["tracking", tenantId, activeStoreId, "findings"] as const;

/** `hasTrackedProducts`: read once per tenant and kept for five minutes. */
export function useTrackedProductsQuery(tenantId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: trackingSummaryKey(tenantId),
    enabled: enabled && Boolean(tenantId),
    queryFn: async () => {
      const res = await getTenantTrackingSummary();
      if (res.status !== 200 || !res.data) throw new Error(`tracking summary ${res.status}`);
      return res.data.hasTrackedProducts === true;
    },
    retry: false,
    staleTime: 5 * 60_000,
  });
}
