import { type Rf2ErrorRender, mapRf2Error, readStore, rf2QueryKeys } from "@/lib/rf2-queries";
import type { Store } from "@/lib/useStoreList";
import { useQuery } from "@tanstack/react-query";

/**
 * SF-S2 — one store by id. 404 renders uniformly (FR-004-008). RT-1779 (N1): moved here from
 * `stores/useStoreQueries.ts` (which re-exports it) so the VNext Stores & team workspace reads the
 * same query, under the same key, as the classic store page.
 */
export type StoreDetailResult =
  | { kind: "store"; store: Store }
  | { kind: "error"; render: Rf2ErrorRender };

export function useStoreDetail(storeId: string | undefined) {
  const query = useQuery<StoreDetailResult>({
    queryKey: storeId ? rf2QueryKeys.store(storeId) : ["rf2", "store", "none"],
    enabled: Boolean(storeId),
    queryFn: async () => {
      const res = await readStore(storeId as string);
      if (res.status >= 400) {
        return { kind: "error", render: mapRf2Error({ ...res, context: "store" }) };
      }
      return { kind: "store", store: res.data as Store };
    },
  });
  // isError: the read threw (offline, aborted) and there is no answer to map (RT-1779 review).
  return { result: query.data, isLoading: query.isLoading, isError: query.isError };
}
