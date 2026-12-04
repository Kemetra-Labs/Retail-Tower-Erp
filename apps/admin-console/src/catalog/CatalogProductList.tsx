/**
 * RT-765 — Catalog product list «الأصناف» (CAT-C1a, RT-752 AC 2 and AC 4),
 * read-only. The tenant's products, keyset paged, in the server's order (name
 * A to Z, exact code matches first with a search). With a store in scope the
 * list is requested with `store_id` and the price and availability show
 * the server-resolved store values; with "All stores" they are the tenant's.
 * Filters live in the URL, and a tenant change resets them. A role the API refuses gets the
 * non-disclosing not-available state and no form. Opening a card goes to the
 * product detail (CAT-C1b).
 *
 * RT-1010 (v4.0): the band carries no facts. The list page serves only its cards
 * and a cursor (no store, period or read time to echo, no total), and the
 * active store's name comes from the client's scope, so it stays in the note
 * below the band. Every result state sits in one panel (`catalog-v4`).
 *
 * Modern concept 2/6 (Catalog): the rows are cards (`CatalogResults`), and the
 * category chips sit between the filter bar and the results
 * (`CatalogCategoryChips`). The band's one action stays the import link — there
 * is no "new item" flow to promote (RT-752 D9).
 *
 * RT-1707 (Premium Living, DESIGN.md §14): the surface opts into the scoped
 * theme (`pl-scope`) and gains an optional contextual inspector for one loaded
 * row (`CatalogInspector`). The reads, the URL filters, the cursor and every
 * server value are unchanged.
 */
import { type BrandListState, useCatalogBrands } from "@/brands/useBrands";
import { CatalogImportLink } from "@/catalog-import/CatalogImportLink";
import { ListHeaderBand } from "@/components/ListHeaderBand";
import { useT } from "@/i18n";
import { Fragment, useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { CatalogFilterBar } from "./CatalogFilterBar";
import { CatalogInspector } from "./CatalogInspector";
import { Unavailable } from "./CatalogPager";
import { Results } from "./CatalogResults";
import {
  type CatalogFilters,
  buildListQuery,
  canReadCatalog,
  filtersFromSearch,
  filtersToSearch,
  isDefaultFilters,
  statusFilterKey,
  validateFilters,
} from "./catalogLogic";
import {
  type CatalogCategoriesState,
  type CatalogScope,
  useCatalogCategories,
  useCatalogList,
  useCatalogScope,
} from "./useCatalog";
import "../shell/surface.css";
import "../styles/premium-living.css";
import "./catalog.css";

interface TenantStamp {
  tenantId: string;
}

/**
 * A tenant switch is a scope transition: the previous tenant's filters do not
 * carry over (a category id of another tenant matches nothing). The shell
 * remounts this surface on a scope change (RT-268), so the reset cannot live in
 * component state: the tenant the URL filters belong to is stamped in the
 * history entry. An unstamped entry (a first arrival, a deep link) keeps its
 * filters and is stamped; an entry stamped for another tenant drops them.
 *
 * Returns whether the URL filters are this tenant's to read: until the reset
 * lands, an entry stamped for another tenant reads nothing, so the new tenant is
 * never asked with the old tenant's category.
 */
function useTenantStamp(tenantId: string | null): boolean {
  const location = useLocation();
  const navigate = useNavigate();
  const stamped = (location.state as Partial<TenantStamp> | null)?.tenantId;
  useEffect(() => {
    if (!tenantId || stamped === tenantId) return;
    const state: TenantStamp = { tenantId };
    const search = stamped === undefined ? location.search : "";
    navigate({ pathname: location.pathname, search }, { replace: true, state });
  }, [tenantId, stamped, location.pathname, location.search, navigate]);
  return stamped === undefined || stamped === tenantId;
}

function Shell({
  scope,
  children,
}: Readonly<{ scope: CatalogScope; children: React.ReactNode }>): React.JSX.Element {
  const t = useT();
  return (
    <div className="surface catalog-v4 pl-scope">
      <ListHeaderBand
        group={t("shell.nav.section.stock")}
        title={t("catalog.list.title")}
        subtitle={t.rich("catalog.list.sub", { tenant: <bdi>{scope.tenantName}</bdi> })}
        actions={<CatalogImportLink scope={scope} />}
      />
      {/* A note belongs below the band, never in it (D-V9). */}
      {scope.activeStoreId ? (
        <p className="content__sub">
          {t.rich("catalog.list.storeNote", { store: <bdi>{scope.activeStoreName}</bdi> })}
        </p>
      ) : null}
      {children}
    </div>
  );
}

/**
 * The applied filters in words, for the filtered-empty message. The typed
 * search text and the category name are isolated (`<bdi>`): they can be Latin or
 * Arabic inside a sentence of the other script.
 */
function describeFilters(
  filters: CatalogFilters,
  categoryLabel: string,
  brandLabel: string,
  t: ReturnType<typeof useT>,
): React.ReactNode {
  const parts: { key: string; node: React.ReactNode }[] = [
    ...(filters.q === ""
      ? []
      : [
          {
            key: "q",
            node: t.rich("catalog.summary.q", { q: <bdi dir="auto">{filters.q}</bdi> }),
          },
        ]),
    {
      key: "status",
      node: t("catalog.summary.status", { status: t(statusFilterKey(filters.status)) }),
    },
    ...(filters.categoryId === ""
      ? []
      : [
          {
            key: "category",
            node: t.rich("catalog.summary.category", {
              category: <bdi dir="auto">{categoryLabel}</bdi>,
            }),
          },
        ]),
    ...(filters.brandId === ""
      ? []
      : [
          {
            key: "brand",
            node: t.rich("catalog.summary.brand", { brand: <bdi dir="auto">{brandLabel}</bdi> }),
          },
        ]),
  ];
  return parts.map((part, i) => (
    <Fragment key={part.key}>
      {i > 0 ? t("catalog.summary.join") : null}
      {part.node}
    </Fragment>
  ));
}

/** The navigation state that marks which tenant the URL filters belong to. */
function stampFor(tenantId: string): { state: TenantStamp } {
  return { state: { tenantId } };
}

/** A name that is not known yet (loading, or the list failed) is not "unavailable". */
function categoryLabelOf(
  categories: CatalogCategoriesState,
  categoryId: string,
  t: ReturnType<typeof useT>,
): string {
  const known = categories.categories.find((c) => c.categoryId.toLowerCase() === categoryId)?.name;
  if (known) return known;
  const unknownYet = categories.isLoading || categories.failed;
  return t(unknownYet ? "catalog.filter.categorySelected" : "catalog.filter.categoryStale");
}

/** RT-1338: the same rule for the brand filter's label. */
function brandLabelOf(brands: BrandListState, brandId: string, t: ReturnType<typeof useT>): string {
  const known = brands.brands.find((b) => b.brandId.toLowerCase() === brandId)?.name;
  if (known) return known;
  return t(
    brands.isLoading || brands.failed
      ? "catalog.filter.brandSelected"
      : "catalog.filter.brandStale",
  );
}

/** The filters the URL asks for, and the query they make (none when refused or invalid). */
function useAppliedFilters(scope: CatalogScope, search: URLSearchParams, filtersOwned: boolean) {
  const filters = filtersFromSearch(search);
  const errors = validateFilters(filters);
  // A refused role reads nothing: the server would answer the same 404.
  const readable = canReadCatalog(scope.role) && Object.keys(errors).length === 0 && filtersOwned;
  const query = readable ? buildListQuery(filters, scope.activeStoreId) : null;
  return { filters, errors, query };
}

function CatalogContent({
  scope,
  tenantId,
  filtersOwned,
}: Readonly<{
  scope: CatalogScope;
  tenantId: string;
  filtersOwned: boolean;
}>): React.JSX.Element {
  const t = useT();
  const [search, setSearch] = useSearchParams();
  const { filters, errors, query } = useAppliedFilters(scope, search, filtersOwned);
  const list = useCatalogList(scope, query);
  const categories = useCatalogCategories(tenantId, true);
  const brands = useCatalogBrands(tenantId, true);
  const stamp = stampFor(tenantId);
  // RT-1707: the inspector shows one loaded row. It is closed by default, reads nothing of its
  // own, and closes by itself when its row leaves the list (a filter or scope change).
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const inspected = query ? (list.rows.find((p) => p.productId === inspectedId) ?? null) : null;
  const toggleInspect = (productId: string) =>
    setInspectedId((current) => (current === productId ? null : productId));
  const clearFilters = () => setSearch(new URLSearchParams(), stamp);
  const applyFilters = (next: CatalogFilters) => setSearch(filtersToSearch(next), stamp);
  return (
    <Shell scope={scope}>
      <CatalogFilterBar
        applied={filters}
        categories={categories.categories}
        categoriesLoading={categories.isLoading}
        categoriesFailed={categories.failed}
        brands={brands.brands}
        brandsLoading={brands.isLoading}
        brandsFailed={brands.failed}
        initialErrors={errors}
        onApply={applyFilters}
        onClear={clearFilters}
      />
      {query ? (
        <div className={`catalog-split${inspected ? " catalog-split--inspecting" : ""}`}>
          <div className="catalog-split__list">
            <Results
              list={list}
              storeInScope={Boolean(scope.activeStoreId)}
              filtered={!isDefaultFilters(filters)}
              summary={describeFilters(
                filters,
                categoryLabelOf(categories, filters.categoryId, t),
                brandLabelOf(brands, filters.brandId, t),
                t,
              )}
              searching={filters.q !== ""}
              onClearFilters={clearFilters}
              inspectedId={inspected?.productId ?? null}
              onInspect={toggleInspect}
            />
          </div>
          {inspected ? (
            <CatalogInspector
              product={inspected}
              storeInScope={Boolean(scope.activeStoreId)}
              onClose={() => setInspectedId(null)}
            />
          ) : null}
        </div>
      ) : null}
    </Shell>
  );
}

export function CatalogProductList(): React.JSX.Element {
  const t = useT();
  const scope = useCatalogScope();
  const filtersOwned = useTenantStamp(scope.tenantId);

  if (!scope.tenantId) {
    return (
      <div className="surface pl-scope">
        <p className="content__sub">{t("catalog.list.scopePrompt")}</p>
      </div>
    );
  }
  if (!canReadCatalog(scope.role)) {
    return (
      <Shell scope={scope}>
        <div className="section-panel catalog-results">
          <Unavailable />
        </div>
      </Shell>
    );
  }
  return <CatalogContent scope={scope} tenantId={scope.tenantId} filtersOwned={filtersOwned} />;
}
