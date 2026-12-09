import { canReadCatalog } from "@/catalog-core/catalogLogic";
import { canReadUnknownItems } from "@/catalog-core/unknownItemAccess";
import { useCatalogScope } from "@/catalog-core/useCatalog";
import { useQueryClient } from "@tanstack/react-query";
import { NavLink, useParams } from "react-router";
import { useCopy } from "../copy";
import { useShell } from "../frame/context";
import { scopeLabel } from "../frame/scopeLabel";
import { Catalog } from "../products/Catalog";
import { Unmatched } from "../products/Unmatched";
import { type ProductsCopy, useProductsCopy } from "../products/copy";
import {
  type LinkKey,
  type ProductsView,
  readableProductId,
  viewOf,
  workspaceLinks,
} from "../products/logic";
import { Message } from "../products/parts";
import { UNMATCHED_PATH } from "../products/unmatchedLogic";
import { useScopedFreshness } from "../useScopedFreshness";
import { ClassicLinks, StaleBanners, useRefreshState, useWorkspaceTitle } from "../workspace";
import { ProductPage } from "./ProductPage";
import { NoAccessPage, WorkspaceHead } from "./parts";
import "../products/products.css";

/**
 * RT-1735 the Products workspace, slice S1 (RT-1734 design, owner decisions D1 to D8 of 2026-12-07).
 * Read-only: the Catalog (list, filters, contextual inspector) and a product's page, on the existing
 * console catalog reads and the existing permissions. Every write, import, brands and unmatched
 * barcodes stay on the current console as role-gated links. No "New item" (create stays held, D9
 * RT-768), no on-hand, ERP identity or thumbnails (D4). A role the catalog API refuses gets the
 * access card and no read is made. Reads happen on view load, filter change, Load more and Refresh.
 */

/** The reads this page owns: the catalog list, categories, brands and a product's detail. */
const isCatalogRead = (key: readonly unknown[]): boolean => key[0] === "catalog";
/** RT-1742: the Unmatched view's reads, the unknown-items queue and its entries. */
const isUnmatchedRead = (key: readonly unknown[]): boolean => key[0] === "rf4a";

const LINK_TEXT: Record<LinkKey, keyof ProductsCopy> = {
  import: "linkImport",
  brands: "linkBrands",
};

function Tabs({
  c,
  view,
  unmatched,
  links,
}: Readonly<{ c: ProductsCopy; view: ProductsView; unmatched: boolean; links: string[][] }>) {
  return (
    <nav className="d-tabs d-prod-tabs" aria-label={c.views}>
      <NavLink to="/next/products" end aria-current={view === "catalog" ? "page" : undefined}>
        {c.tCatalog}
      </NavLink>
      {/* RT-1742: offered to the roles the queue's list route serves (owner, organization admin,
          store manager); the server stays the authority. */}
      {unmatched ? (
        <NavLink to={UNMATCHED_PATH} aria-current={view === "unmatched" ? "page" : undefined}>
          {c.tUnmatched}
        </NavLink>
      ) : null}
      <ClassicLinks className="d-prod-classic" label={c.classic} links={links} />
    </nav>
  );
}

export default function ProductsPage(): React.JSX.Element {
  const shell = useCopy();
  const c = useProductsCopy();
  const { adapter } = useShell();
  const qc = useQueryClient();
  const scope = useCatalogScope();
  const { view: urlView, item } = useParams();
  const view = viewOf(urlView);
  const readable = canReadCatalog(scope.role);
  const unmatched = canReadUnknownItems(scope.role);
  const isOwn = view === "unmatched" ? isUnmatchedRead : isCatalogRead;
  const { readAt, fetching } = useScopedFreshness(isOwn);
  const freshness = useRefreshState(readAt, fetching);
  const scopeName = scopeLabel(adapter.scope, shell).name;

  const label = view === "unmatched" ? c.tUnmatched : c.tCatalog;
  useWorkspaceTitle(c.title, label, readable);

  if (!readable) {
    return <NoAccessPage title={c.title} heading={c.noAccessTitle} body={c.noAccessBody} />;
  }

  // A new walk from the first page (never a refetch of every loaded page), and the other reads again.
  const refresh = () => {
    if (view === "unmatched") {
      void qc.resetQueries({
        predicate: (q) => isUnmatchedRead(q.queryKey) && q.queryKey.at(-1) === "walk",
      });
      void qc.invalidateQueries({
        predicate: (q) => isUnmatchedRead(q.queryKey) && q.queryKey.at(-1) !== "walk",
      });
      return;
    }
    void qc.resetQueries({ queryKey: ["catalog", "products"] });
    void qc.invalidateQueries({
      predicate: (q) => isCatalogRead(q.queryKey) && q.queryKey[1] !== "products",
    });
  };
  const banners = <StaleBanners c={c} state={freshness} refresh={refresh} />;

  if (view === "product") {
    return (
      <div className="d-today-body">
        {banners}
        <ProductPage c={c} scope={scope} productId={readableProductId(item)} />
      </div>
    );
  }

  const links = workspaceLinks(adapter.allowedPaths).map(([to, key]) => [
    to,
    c[LINK_TEXT[key]] as string,
  ]);
  return (
    <>
      <WorkspaceHead
        c={c}
        showing={shell.showing}
        scopeName={scopeName}
        readAt={readAt}
        state={freshness}
        fetching={fetching}
        onRefresh={refresh}
      />
      <Tabs c={c} view={view} unmatched={unmatched} links={links} />
      <div className="d-today-body">
        {banners}
        {view !== "unmatched" ? <Catalog c={c} scope={scope} scopeName={scopeName} /> : null}
        {view === "unmatched" && unmatched ? (
          <Unmatched c={c} scope={scope} scopeName={scopeName} />
        ) : null}
        {view === "unmatched" && !unmatched ? (
          <Message title={c.uNoAccessTitle} body={c.uNoAccessBody} />
        ) : null}
      </div>
    </>
  );
}
