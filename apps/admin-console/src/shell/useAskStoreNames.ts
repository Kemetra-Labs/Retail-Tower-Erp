/** The store names an Ask panel's answer shows. The panels import foundation folders only, so the shell passes this in. */
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { useStoreList } from "@/stores/useStoreQueries";
import { useMemo } from "react";

export function useAskStoreNames(): ReadonlyMap<string, string> {
  const { context } = useActiveContextValue();
  const { result } = useStoreList(context?.active_tenant?.id ?? null);
  return useMemo(() => {
    const rows = result?.kind === "rows" && Array.isArray(result.rows) ? result.rows : [];
    return new Map(rows.map((s) => [s.id, s.name ?? s.id]));
  }, [result]);
}
