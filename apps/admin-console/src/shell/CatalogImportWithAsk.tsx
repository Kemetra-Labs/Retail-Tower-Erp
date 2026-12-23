/**
 * RTV-56: the classic import workspace of one batch, with the catalog Ask panel about that batch
 * below it. Composed here, so `src/catalog-import` needs no new import edge. Loaded on demand by
 * the route (RT-962).
 */
import { CatalogImportWorkspace } from "@/catalog-import/CatalogImportWorkspace";
import { CatalogAsk } from "@/shell/CatalogAsk";
import { useParams } from "react-router";

const BATCH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function CatalogImportWithAsk(): React.JSX.Element {
  const { batchId = "" } = useParams();
  return (
    <>
      <CatalogImportWorkspace />
      {BATCH_ID.test(batchId) ? (
        <CatalogAsk key={batchId} page={{ kind: "import", batchId }} collapsed />
      ) : null}
    </>
  );
}
