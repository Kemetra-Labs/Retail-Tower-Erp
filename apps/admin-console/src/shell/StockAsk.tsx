/** RTV-64: the composition of the stock Ask panel (`src/stock-ask`), as `CatalogAsk`. */
import { StockAskMount, type StockAskMountProps } from "@/stock-ask/StockAskMount";
import { useAskStoreNames } from "./useAskStoreNames";

export function StockAsk(
  props: Readonly<Omit<StockAskMountProps, "useStoreNames">>,
): React.JSX.Element {
  return <StockAskMount {...props} useStoreNames={useAskStoreNames} />;
}
