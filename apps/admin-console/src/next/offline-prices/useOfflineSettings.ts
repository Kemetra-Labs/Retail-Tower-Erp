import { requestIdStringOf } from "@/lib/backend-envelope";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import {
  type OfflineValue,
  type PublishStoreOfflineBody,
  type PublishTenantOfflineBody,
  type StoreOfflineSettings,
  type TenantOfflineSettings,
  getStoreOfflineSettings,
  getTenantOfflineSettings,
  publishStoreOfflineSettings,
  publishTenantOfflineSettings,
} from "@/lib/pricing-offline-settings-queries";
import { type QueryClient, type QueryKey, useQuery } from "@tanstack/react-query";
import { type Answer, answerOf } from "./logic";

/**
 * RTV-20 B6: the two reads and the two publishes. A failed read is data (no retry), as the other
 * settings views do. Every publish sends a fresh `Idempotency-Key`: `expectedRevisionId` already
 * stops a second write, and a key is never replayed, so an old stored answer can't come back.
 */
const offlineKeys = {
  tenant: (tenantId: string) => ["pricing-offline", tenantId, "tenant"] as const,
  stores: (tenantId: string) => ["pricing-offline", tenantId, "store"] as const,
  store: (tenantId: string, storeId: string) =>
    ["pricing-offline", tenantId, "store", storeId] as const,
};

type Read<T> =
  | { kind: "ok"; data: T }
  | { kind: "unavailable" }
  | { kind: "error"; status: number; requestId?: string };

/** What a sheet changes, as last read: the value in force and the revision to publish against. */
export interface Current {
  value: OfflineValue;
  revision: string | null;
  /** A store only: the organization's value, and whether the store has its own. */
  organization?: OfflineValue;
  overridden?: boolean;
}

export const tenantCurrent = (data: TenantOfflineSettings): Current => ({
  value: data.tenantLevel.value,
  revision: data.latestRevisionId,
});

export const storeCurrent = (data: StoreOfflineSettings): Current => ({
  value: data.effective.value,
  revision: data.latestRevisionId,
  organization: data.tenantLevel.value,
  overridden: data.effective.policySource === "store",
});

type Response = { status: number; data?: unknown; error?: unknown };

function readOf<T>(res: Response, levels: readonly string[]): Read<T> {
  if (res.status === 404) return { kind: "unavailable" };
  // A 200 that is not the contract's shape is a failed read, never a half-drawn screen.
  const body = res.data as Record<string, { value?: unknown } | undefined> | undefined;
  if (res.status === 200 && levels.every((level) => body?.[level]?.value)) {
    return { kind: "ok", data: res.data as T };
  }
  return { kind: "error", status: res.status, requestId: requestIdStringOf(res.error) };
}

function useLevelRead<T>(
  queryKey: QueryKey,
  get: () => Promise<Response>,
  levels: readonly string[],
) {
  const query = useQuery<Read<T>>({
    queryKey,
    retry: false,
    // Offline, a read must fail and say so: a paused one would hold an open sheet with no words.
    networkMode: "always",
    refetchOnReconnect: true,
    queryFn: async () => readOf<T>(await get(), levels),
  });
  const failed: Read<T> | undefined = query.isError ? { kind: "error", status: 0 } : undefined;
  const read = failed ?? query.data;
  return {
    read,
    isLoading: query.isLoading,
    refetch: () => void query.refetch(),
    /** Read again for an open sheet: the value, or nothing if it could not be read. */
    reread: async (): Promise<T | undefined> => {
      const next = await query.refetch();
      return !next.isError && next.data?.kind === "ok" ? next.data.data : undefined;
    },
  };
}

export function useTenantOffline(tenantId: string) {
  return useLevelRead<TenantOfflineSettings>(
    offlineKeys.tenant(tenantId),
    () => getTenantOfflineSettings(tenantId),
    ["tenantLevel"],
  );
}

export function useStoreOffline(tenantId: string, storeId: string) {
  return useLevelRead<StoreOfflineSettings>(
    offlineKeys.store(tenantId, storeId),
    () => getStoreOfflineSettings(storeId),
    ["effective", "tenantLevel"],
  );
}

async function publish(send: (key: string) => Promise<Response>, saved: (data: unknown) => void) {
  let res: Response;
  try {
    res = await send(newIdempotencyKey());
  } catch {
    return { kind: "unknown" } satisfies Answer;
  }
  const answer = answerOf(res.status, res.error);
  if (answer.kind === "saved") saved(res.data);
  return answer;
}

/** A 201 is that level's new read; anything else in its body just reads it again. */
function keep(qc: QueryClient, key: QueryKey, data: unknown, levels: readonly string[]): void {
  const read = readOf<unknown>({ status: 200, data }, levels);
  if (read.kind === "ok") qc.setQueryData(key, read);
  else void qc.invalidateQueries({ queryKey: key });
}

export function publishTenant(
  qc: QueryClient,
  tenantId: string,
  body: PublishTenantOfflineBody,
): Promise<Answer> {
  return publish(
    (key) => publishTenantOfflineSettings(tenantId, body, key),
    (data) => {
      keep(qc, offlineKeys.tenant(tenantId), data, ["tenantLevel"]);
      // Every store without its own value follows the organization's.
      void qc.invalidateQueries({ queryKey: offlineKeys.stores(tenantId) });
    },
  );
}

export function publishStore(
  qc: QueryClient,
  tenantId: string,
  storeId: string,
  body: PublishStoreOfflineBody,
): Promise<Answer> {
  return publish(
    (key) => publishStoreOfflineSettings(storeId, body, key),
    (data) => keep(qc, offlineKeys.store(tenantId, storeId), data, ["effective", "tenantLevel"]),
  );
}
