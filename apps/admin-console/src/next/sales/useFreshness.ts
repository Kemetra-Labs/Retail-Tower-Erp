import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { lastGoodRead } from "./freshness";

const SALES_KEYS = new Set(["sales", "sales-summary", "sales-by-store"]);

export const isFetchingSales = (key: readonly unknown[]): boolean => SALES_KEYS.has(String(key[0]));

/**
 * The page's "Updated" time: the last successful read of what is on screen (null until one succeeds),
 * re-read each time the sales reads settle. Old figures stay up while a Refresh runs, and a failed
 * Refresh does not move the time (freshness.ts). `fetching` is whether any sales read is in flight.
 */
export function useReadFreshness(): { readAt: number | null; fetching: boolean } {
  const qc = useQueryClient();
  const fetching = useIsFetching({ predicate: (q) => isFetchingSales(q.queryKey) }) > 0;
  const readNow = useCallback(
    () =>
      lastGoodRead(
        qc
          .getQueryCache()
          .findAll({ predicate: (q) => isFetchingSales(q.queryKey) })
          .map((q) => ({ observers: q.getObserversCount(), dataUpdatedAt: q.state.dataUpdatedAt })),
      ),
    [qc],
  );
  const [readAt, setReadAt] = useState<number | null>(readNow);
  const [wasFetching, setWasFetching] = useState(false);
  useEffect(() => {
    if (fetching) setWasFetching(true);
    else if (wasFetching) {
      setWasFetching(false);
      setReadAt(readNow());
    }
  }, [fetching, wasFetching, readNow]);
  return { readAt, fetching };
}
