/** RTV-64: the composition of the stock Ask panel (`src/stock-ask`), as `CatalogAsk`. */
import { StockAskMount, type StockAskMountProps } from "@/stock-ask/StockAskMount";
import { useAskStoreNames } from "./useAskStoreNames";

export function StockAsk({ page }: Readonly<Pick<StockAskMountProps, "page">>): React.JSX.Element {
  return <StockAskMount page={page} useStoreNames={useAskStoreNames} />;
}
