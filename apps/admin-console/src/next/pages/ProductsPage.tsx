import { canReadCatalog } from "@/catalog-core/catalogLogic";
import { type CatalogScope, useCatalogScope } from "@/catalog-core/useCatalog";
import { canReadUnknownItems } from "@/lib/unknownItemAccess";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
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
import { type UnmatchedCopy, useUnmatchedCopy } from "../products/unmatchedCopy";
import { UNMATCHED_PATH } from "../products/unmatchedLogic";
import { useScopedFreshness } from "../useScopedFreshness";
import { ClassicLinks, StaleBanners, useRefreshState } from "../workspace";
import { ProductPage } from "./ProductPage";
import { NoAccessPage, WorkspaceHead } from "./parts";
import "../products/products.css";

/**
 * RT-1735 the Products workspace (RT-1734 design, owner decisions D1 to D8 of 2026-12-07): the
 * Catalog (list, filters, contextual inspector) and a product's page, on the existing console catalog
 * reads and the existing permissions; the product writes since RT-1740/RT-1741; and (RT-1742, S4) the
 * Unmatched barcodes view for the roles the unknown-items queue serves. Import and brands stay on
 * the current console as role-gated links. No "New item" (create stays held, D9
 * RT-768), no on-hand, ERP identity or thumbnails (D4). A role the catalog API refuses gets the
 * access card and no read is made. Reads happen on view load, filter change, Load more and Refresh.
 */

/**
 * The reads this page owns: the catalog list, categories, brands and a product's detail, and
 * (RT-1742) the unknown-items queue and item reads of the Unmatched view.
 */
const isCatalogRead = (key: readonly unknown[]): boolean => key[0] === "catalog";
const isUnmatchedRead = (key: readonly unknown[]): boolean => key[0] === "rf4a";
const isProductsRead = (key: readonly unknown[]): boolean =>
  isCatalogRead(key) || isUnmatchedRead(key);

const LINK_TEXT: Record<LinkKey, keyof ProductsCopy> = {
  import: "linkImport",
  brands: "linkBrands",
};

function Tabs({
  c,
  u,
  view,
  unmatched,
  links,
}: Readonly<{
  c: ProductsCopy;
  u: UnmatchedCopy;
  view: ProductsView;
  unmatched: boolean;
  links: string[][];
}>) {
  return (
    <nav className="d-tabs d-prod-tabs" aria-label={c.views}>
      <NavLink to="/next/products" end aria-current={view === "catalog" ? "page" : undefined}>
        {c.tCatalog}
      </NavLink>
      {unmatched ? (
        <NavLink to={UNMATCHED_PATH} aria-current={view === "unmatched" ? "page" : undefined}>
          {u.tab}
        </NavLink>
      ) : null}
      <ClassicLinks className="d-prod-classic" label={c.classic} links={links} />
    </nav>
  );
}

/** The access card of a view this role cannot open (catalog or unmatched barcodes). */
function useTitle(c: ProductsCopy, u: UnmatchedCopy, view: ProductsView, readable: boolean): void {
  const shell = useCopy();
  const label = view === "unmatched" ? u.tab : c.tCatalog;
  useEffect(() => {
    document.title = `${readable ? `${c.title} · ${label}` : shell.noAccessTitle} · ${shell.previewTitle}`;
  }, [c.title, label, readable, shell.noAccessTitle, shell.previewTitle]);
}

function refreshOf(qc: ReturnType<typeof useQueryClient>, view: ProductsView): () => void {
  if (view === "unmatched") {
    // A new walk from the first page, and the open item again.
    return () => void qc.resetQueries({ predicate: (q) => isUnmatchedRead(q.queryKey) });
  }
  // A new walk from the first page (never a refetch of every loaded page), and the other reads again.
  return () => {
    void qc.resetQueries({ queryKey: ["catalog", "products"] });
    void qc.invalidateQueries({
      predicate: (q) => isCatalogRead(q.queryKey) && q.queryKey[1] !== "products",
    });
  };
}

function ViewBody({
  c,
  u,
  view,
  scope,
  scopeName,
}: Readonly<{
  c: ProductsCopy;
  u: UnmatchedCopy;
  view: ProductsView;
  scope: CatalogScope;
  scopeName: string;
}>) {
  const { adapter } = useShell();
  if (view !== "unmatched") return <Catalog c={c} scope={scope} scopeName={scopeName} />;
  return (
    <Unmatched
      c={u}
      scope={scope}
      scopeName={scopeName}
      stores={adapter.useStores()}
      allowed={adapter.allowedPaths}
    />
  );
}

export default function ProductsPage(): React.JSX.Element {
  const shell = useCopy();
  const c = useProductsCopy();
  const u = useUnmatchedCopy();
  const { adapter } = useShell();
  const qc = useQueryClient();
  const scope = useCatalogScope();
  const { view: urlView, item } = useParams();
  const view = viewOf(urlView);
  const unmatched = canReadUnknownItems(scope.role);
  const readable = canReadCatalog(scope.role) && (view !== "unmatched" || unmatched);
  const { readAt, fetching } = useScopedFreshness(isProductsRead);
  const freshness = useRefreshState(readAt, fetching);
  const scopeName = scopeLabel(adapter.scope, shell).name;
  useTitle(c, u, view, readable);

  if (!readable) {
    const card = view === "unmatched" && canReadCatalog(scope.role) ? u : c;
    return <NoAccessPage title={c.title} heading={card.noAccessTitle} body={card.noAccessBody} />;
  }

  const refresh = refreshOf(qc, view);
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
      <Tabs c={c} u={u} view={view} unmatched={unmatched} links={links} />
      <div className="d-today-body">
        {banners}
        <ViewBody c={c} u={u} view={view} scope={scope} scopeName={scopeName} />
      </div>
    </>
  );
}
