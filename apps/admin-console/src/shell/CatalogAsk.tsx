/**
 * RTV-56: the composition of the catalog Ask panel. The panel (`src/catalog-ask`) imports only
 * foundation folders, so the store names its answers show come from here.
 */
import { CatalogAskMount, type CatalogAskMountProps } from "@/catalog-ask/CatalogAskMount";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { useStoreList } from "@/stores/useStoreQueries";
import { useMemo } from "react";

function useStoreNames(): ReadonlyMap<string, string> {
  const { context } = useActiveContextValue();
  const { result } = useStoreList(context?.active_tenant?.id ?? null);
  return useMemo(() => {
    const rows = result?.kind === "rows" && Array.isArray(result.rows) ? result.rows : [];
    return new Map(rows.map((s) => [s.id, s.name ?? s.id]));
  }, [result]);
}

export function CatalogAsk(
  props: Readonly<Omit<CatalogAskMountProps, "useStoreNames">>,
): React.JSX.Element {
  return <CatalogAskMount {...props} useStoreNames={useStoreNames} />;
}
