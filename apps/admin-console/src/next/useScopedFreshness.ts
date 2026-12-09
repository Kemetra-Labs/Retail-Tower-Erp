import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { lastGoodRead } from "./sales/freshness";

/**
 * A workspace page's "Updated" time: the last successful read of what is on screen (null until one
 * succeeds), re-read each time the workspace's own reads settle. Old figures stay up while a Refresh
 * runs, and a failed Refresh does not move the time (freshness.ts). `fetching` is whether any of the
 * workspace's reads is in flight. `isOwn` picks the workspace's reads by query key and must be stable.
 */
export function useScopedFreshness(isOwn: (key: readonly unknown[]) => boolean): {
  readAt: number | null;
  fetching: boolean;
} {
  const qc = useQueryClient();
  const fetching = useIsFetching({ predicate: (q) => isOwn(q.queryKey) }) > 0;
  const readNow = useCallback(
    () =>
      lastGoodRead(
        qc
          .getQueryCache()
          .findAll({ predicate: (q) => isOwn(q.queryKey) })
          .map((q) => ({ observers: q.getObserversCount(), dataUpdatedAt: q.state.dataUpdatedAt })),
      ),
    [qc, isOwn],
  );
  const [readAt, setReadAt] = useState<number | null>(readNow);
  const [wasFetching, setWasFetching] = useState(false);
  // A new `isOwn` (a page switching views) reads the time again, also when the view's list is
  // served from a fresh cache and no request starts (RT-1742).
  useEffect(() => setReadAt(readNow()), [readNow]);
  useEffect(() => {
    if (fetching) setWasFetching(true);
    else if (wasFetching) {
      setWasFetching(false);
      setReadAt(readNow());
    }
  }, [fetching, wasFetching, readNow]);
  return { readAt, fetching };
}
