import { consoleGetTenantAccessEntitlement } from "@/lib/tenant-access-queries";
import { useQuery } from "@tanstack/react-query";

/**
 * RT-1350 slice 5a, moved out of `shell/AccessLimitedBanner` for RTV-151 so the setup checklist
 * shares its read: whether Retail Tower has activated the organization. `null` is "not known": any
 * refusal, a 5xx, no network or a body outside the contract, never "activated".
 */
export interface TenantAccess {
  restricted: boolean;
  unlockRequested: boolean;
}

async function fetchAccess(tenantId: string): Promise<TenantAccess | null> {
  try {
    const res = await consoleGetTenantAccessEntitlement(tenantId);
    const body = res.data;
    if (res.status !== 200 || !body) return null;
    if (body.state !== "restricted" && body.state !== "unrestricted") return null;
    return { restricted: body.state === "restricted", unlockRequested: !!body.unlock_requested_at };
  } catch {
    return null;
  }
}

export function useTenantAccess(tenantId: string | undefined, enabled: boolean) {
  return useQuery<TenantAccess | null>({
    queryKey: ["tenant-access-entitlement", tenantId],
    queryFn: () => fetchAccess(tenantId as string),
    enabled: enabled && !!tenantId,
    retry: false,
  });
}
