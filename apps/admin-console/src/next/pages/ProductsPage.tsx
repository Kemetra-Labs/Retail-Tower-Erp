import { canReadCatalog } from "@/catalog-core/catalogLogic";
import { useCatalogScope } from "@/catalog-core/useCatalog";
import { canReadUnknownItems } from "@/lib/unknownItemAccess";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { NavLink, useParams } from "react-router";
import { useCopy } from "../copy";
import { useShell } from "../frame/context";
import { scopeLabel } from "../frame/scopeLabel";
import { Brands } from "../products/Brands";
import { Catalog } from "../products/Catalog";
import { Categories } from "../products/Categories";
import { Labels } from "../products/Labels";
import { Unmatched } from "../products/Unmatched";
import { BRANDS_PATH } from "../products/brandsLogic";
import { CATEGORIES_PATH } from "../products/categoriesLogic";
import { type ProductsCopy, useProductsCopy } from "../products/copy";
import {
  LABELS_PATH,
  type LinkKey,
  type ProductsView,
  readableProductId,
  viewOf,
  workspaceLinks,
} from "../products/logic";
import { Message } from "../products/parts";
import { UNMATCHED_PATH } from "../products/unmatchedLogic";
import { AskSlot } from "../sales/AskSlot";
import { useScopedFreshness } from "../useScopedFreshness";
import { ClassicLinks, StaleBanners, useRefreshState, useWorkspaceTitle } from "../workspace";
import { ProductPage } from "./ProductPage";
import { NoAccessPage, WorkspaceHead } from "./parts";
import "../products/products.css";

/**
 * RT-1735 the Products workspace, slice S1 (RT-1734 design, owner decisions D1 to D8 of 2026-12-07);
 * views added since: Unmatched barcodes (RT-1742, S4), Brands (RT-1743, S5), Categories (RTV-165) and Shelf
 * labels (RTV-160).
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
/** RT-1743: the Brands view's one read, the tenant's brand list. */
const isBrandsRead = (key: readonly unknown[]): boolean =>
  key[0] === "catalog" && key[1] === "brands";
/** RTV-165: the Categories view's one read, the tenant's category list. */
const isCategoriesRead = (key: readonly unknown[]): boolean =>
  key[0] === "catalog" && key[1] === "categories";

const OWN_READS: Record<ProductsView, (key: readonly unknown[]) => boolean> = {
  catalog: isCatalogRead,
  product: isCatalogRead,
  unmatched: isUnmatchedRead,
  brands: isBrandsRead,
  categories: isCategoriesRead,
  labels: isCatalogRead,
};

const LINK_TEXT: Record<LinkKey, keyof ProductsCopy> = {
  import: "linkImport",
};

const VIEW_LABEL: Record<ProductsView, keyof ProductsCopy> = {
  catalog: "tCatalog",
  product: "tCatalog",
  unmatched: "tUnmatched",
  brands: "tBrands",
  categories: "tCategories",
  labels: "tLabels",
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
      {/* RT-1743: brands are read by the roles that read the catalog, so every reader has the tab. */}
      <NavLink to={BRANDS_PATH} aria-current={view === "brands" ? "page" : undefined}>
        {c.tBrands}
      </NavLink>
      <NavLink to={CATEGORIES_PATH} aria-current={view === "categories" ? "page" : undefined}>
        {c.tCategories}
      </NavLink>
      {/* RTV-160: a label shows one store's price; the catalog's readers can print it. */}
      <NavLink to={LABELS_PATH} aria-current={view === "labels" ? "page" : undefined}>
        {c.tLabels}
      </NavLink>
      <ClassicLinks className="d-prod-classic" label={c.classic} links={links} />
    </nav>
  );
}

/**
 * Refresh what the view shows: a list walk again from its first page (never a refetch of every
 * loaded page), and the view's other reads again. The Brands and Categories views read their one list again.
 */
function refreshView(qc: QueryClient, view: ProductsView): void {
  if (view === "unmatched") {
    void qc.resetQueries({
      predicate: (q) => isUnmatchedRead(q.queryKey) && q.queryKey.at(-1) === "walk",
    });
    void qc.invalidateQueries({
      predicate: (q) => isUnmatchedRead(q.queryKey) && q.queryKey.at(-1) !== "walk",
    });
    return;
  }
  if (view === "brands" || view === "categories") {
    void qc.invalidateQueries({ predicate: (q) => OWN_READS[view](q.queryKey) });
    return;
  }
  void qc.resetQueries({ queryKey: ["catalog", "products"] });
  void qc.invalidateQueries({
    predicate: (q) => isCatalogRead(q.queryKey) && q.queryKey[1] !== "products",
  });
}

/** The list views: each view renders only itself (Unmatched only for the roles its API serves). */
function ViewBody({
  c,
  view,
  scope,
  scopeName,
  unmatched,
}: Readonly<{
  c: ProductsCopy;
  view: ProductsView;
  scope: ReturnType<typeof useCatalogScope>;
  scopeName: string;
  unmatched: boolean;
}>): React.JSX.Element {
  if (view === "brands") return <Brands c={c} scope={scope} />;
  if (view === "categories") return <Categories c={c} scope={scope} />;
  if (view === "labels") return <Labels c={c} scope={scope} scopeName={scopeName} />;
  if (view !== "unmatched") return <Catalog c={c} scope={scope} scopeName={scopeName} />;
  if (unmatched) return <Unmatched c={c} scope={scope} scopeName={scopeName} />;
  return <Message title={c.uNoAccessTitle} body={c.uNoAccessBody} />;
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
  const isOwn = OWN_READS[view];
  const { readAt, fetching } = useScopedFreshness(isOwn);
  const freshness = useRefreshState(readAt, fetching);
  const scopeName = scopeLabel(adapter.scope, shell).name;

  const label = c[VIEW_LABEL[view]] as string;
  useWorkspaceTitle(c.title, label, readable);

  if (!readable) {
    return <NoAccessPage title={c.title} heading={c.noAccessTitle} body={c.noAccessBody} />;
  }

  const refresh = () => refreshView(qc, view);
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
        {view === "brands" || view === "categories" || view === "labels" ? null : (
          <AskSlot slot={adapter.catalogAsk} label={c.askSlotLabel} />
        )}
        <ViewBody c={c} view={view} scope={scope} scopeName={scopeName} unmatched={unmatched} />
      </div>
    </>
  );
}
