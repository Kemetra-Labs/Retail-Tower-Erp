import { useSearchParams } from "react-router";

/** Sets URL params (null deletes); `keepSel` keeps the open record (`?sel=`). */
export type SetParams = (patch: Record<string, string | null>, keepSel?: boolean) => void;

/**
 * A list view's URL params and their setter. Every change replaces the history entry (a filter is
 * not a step Back undoes) and closes the open record unless `keepSel` is passed. Shared by the Sales
 * receipts list and the Books queues (RT-1785).
 */
export function useSetParams(): [URLSearchParams, SetParams] {
  const [params, setParams] = useSearchParams();
  const set: SetParams = (patch, keepSel = false) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(patch)) {
          if (v) next.set(k, v);
          else next.delete(k);
        }
        if (!keepSel) next.delete("sel");
        return next;
      },
      { replace: true },
    );
  return [params, set];
}
