import { type Rf2ErrorRender, listStores, mapRf2Error, rf2QueryKeys } from "@/lib/rf2-queries";
import { useQuery } from "@tanstack/react-query";

/**
 * The active tenant's store list (moved from `stores/useStoreQueries.ts` for RT-1755, so VNext can
 * read every tenant store, e.g. a transfer's destination, without importing `@/stores`). Imports
 * only `lib` and react-query; `stores/useStoreQueries.ts` re-exports it.
 */
export type Store = {
  id: string;
  tenant_id?: string;
  code: string;
  name: string;
  /** The store's IANA time zone (RT-401); shift and sales times are shown in it. */
  timezone?: string;
  is_active?: boolean;
  created_at?: string;
  updated_at?: string;
};

export type StoreListResult =
  | { kind: "rows"; rows: Store[] }
  | { kind: "error"; render: Rf2ErrorRender };

/**
 * SF-S1 — the active tenant's stores. `activeTenantId` gates the query: when it
 * is null the caller pre-routes to the scope chooser and the query stays
 * disabled (no `listStores`, no scope-401). The key is scoped by tenant id so a
 * tenant switch re-scopes the cache (S7).
 */
export function useStoreList(activeTenantId: string | null) {
  const query = useQuery<StoreListResult>({
    queryKey: rf2QueryKeys.stores(activeTenantId),
    enabled: Boolean(activeTenantId),
    queryFn: async () => {
      const res = await listStores();
      if (res.status >= 400) {
        return { kind: "error", render: mapRf2Error({ ...res, context: "store" }) };
      }
      return { kind: "rows", rows: (res.data as Store[] | undefined) ?? [] };
    },
  });
  return {
    result: query.data,
    isLoading: query.isLoading,
    // A rejected request (the network) has no `result`: callers need this to tell it from "no stores".
    isError: query.isError,
    refetch: () => void query.refetch(),
  };
}
