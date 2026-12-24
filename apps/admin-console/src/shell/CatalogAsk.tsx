/**
 * RTV-56: the composition of the catalog Ask panel. The panel (`src/catalog-ask`) imports only
 * foundation folders, so the store names its answers show come from here.
 */
import { CatalogAskMount, type CatalogAskMountProps } from "@/catalog-ask/CatalogAskMount";
import { useAskStoreNames } from "./useAskStoreNames";

export function CatalogAsk(
  props: Readonly<Omit<CatalogAskMountProps, "useStoreNames">>,
): React.JSX.Element {
  return <CatalogAskMount {...props} useStoreNames={useAskStoreNames} />;
}
