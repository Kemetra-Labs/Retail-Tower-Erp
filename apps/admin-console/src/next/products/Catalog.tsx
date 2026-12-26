import {
  type CatalogFilters,
  buildListQuery,
  defaultFilters,
  filtersFromSearch,
  filtersToSearch,
  isDefaultFilters,
  validateFilters,
} from "@/catalog-core/catalogLogic";
import { useCatalogBrands } from "@/catalog-core/useBrands";
import {
  type CatalogListState,
  type CatalogScope,
  useCatalogCategories,
  useCatalogList,
} from "@/catalog-core/useCatalog";
import { useT } from "@/i18n";
import type { CatalogProduct } from "@/lib/catalog-queries";
import { TAX_CATEGORIES, taxCategoryKey, taxCategoryOf } from "@/lib/tax-category";
import { Link, useSearchParams } from "react-router";
import { FilterChip, type FilterOption, ScopeChip } from "../filters";
import { ScrollRegion } from "../table";
import { shortRef } from "../today/format";
import { Panel } from "../today/parts";
import { Segmented } from "../ui";
import { LoadMoreButton } from "../workspace";
import { Inspector } from "./Inspector";
import { type ProductsCopy, statusLabel } from "./copy";
import { rowCode, rowPrice } from "./logic";
import { Availability, FailureView, Loading, Message, Price, StatusPill } from "./parts";

/**
 * RT-1735 the Catalog view (RT-1734 S1). One `consoleListCatalogProducts` walk: keyset pages of 50,
 * status `active` by default, the search text sent exactly as typed, category and brand from the URL,
 * and `store_id` only when a store is in scope (then each row carries the server's `storeView`). Load
 * more follows `nextCursor` and drops a product seen twice; the footer says how many are loaded and
 * never infers a total. The inspector reads the loaded row only. Reads happen on view load, filter
 * change, Load more and Refresh: never on a timer.
 */
interface Props {
  c: ProductsCopy;
  scope: CatalogScope;
  /** The scope chip's text: the active store, All stores or My stores. */
  scopeName: string;
}

type SetFilters = (next: CatalogFilters | null, sel?: string | null) => void;

const STATUSES = ["active", "inactive", "retired", "any"] as const;

/** The chip's choices; a value from the URL that the list does not name still shows, by short id. */
function optionsOf(
  rows: ReadonlyArray<{ id: string; name: string }>,
  value: string,
): FilterOption[] {
  const options = rows.map((r) => ({ value: r.id.toLowerCase(), label: r.name }));
  if (value !== "" && !options.some((o) => o.value === value)) {
    options.push({ value, label: shortRef(value) });
  }
  return options;
}

function SearchForm({
  c,
  q,
  set,
  filters,
}: Readonly<{ c: ProductsCopy; q: string; set: SetFilters; filters: CatalogFilters }>) {
  return (
    <form
      className="d-prod-search"
      // A search writes the URL; it is not unsaved work for the shell's leave guard (RT-1809).
      data-dirty-guard="off"
      onSubmit={(e) => {
        e.preventDefault();
        const v = new FormData(e.currentTarget).get("q");
        // Sent verbatim: an exact code keeps its leading zeros and every space.
        set({ ...filters, q: typeof v === "string" ? v : "" });
      }}
    >
      <label className="d-input d-input--search">
        <span className="d-sr">{c.search}</span>
        <input key={q} name="q" type="search" defaultValue={q} placeholder={c.search} dir="auto" />
      </label>
      <button type="submit" className="d-btn d-btn--sm">
        {c.searchGo}
      </button>
      {q !== "" ? (
        <button
          type="button"
          className="d-btn d-btn--text d-btn--sm"
          onClick={() => set({ ...filters, q: "" })}
        >
          {c.searchClear}
        </button>
      ) : null}
    </form>
  );
}

function Filters({
  c,
  scope,
  scopeName,
  filters,
  set,
}: Readonly<{
  c: ProductsCopy;
  scope: CatalogScope;
  scopeName: string;
  filters: CatalogFilters;
  set: SetFilters;
}>) {
  const t = useT();
  const categories = useCatalogCategories(scope.tenantId, true);
  const brands = useCatalogBrands(scope.tenantId);
  const categoryOptions = optionsOf(
    categories.categories.map((x) => ({ id: x.categoryId, name: x.name })),
    filters.categoryId,
  );
  const brandOptions = optionsOf(
    brands.brands.map((x) => ({ id: x.brandId, name: x.name })),
    filters.brandId,
  );
  return (
    <section className="d-panel d-prod-filters" aria-label={c.filters}>
      <SearchForm c={c} q={filters.q} set={set} filters={filters} />
      <div className="d-prod-chips">
        <ScopeChip label={c.scope}>{scopeName}</ScopeChip>
        <Segmented
          label={c.status}
          value={filters.status}
          options={STATUSES.map((s) => ({
            value: s,
            label: s === "any" ? c.statusAny : statusLabel(c, s),
          }))}
          onChange={(status) => set({ ...filters, status })}
        />
        <FilterChip
          label={c.category}
          options={categoryOptions}
          value={filters.categoryId || null}
          clearLabel={c.clear}
          onChange={(v) => set({ ...filters, categoryId: v ?? "" })}
        />
        <FilterChip
          label={c.brand}
          options={brandOptions}
          value={filters.brandId || null}
          clearLabel={c.clear}
          onChange={(v) => set({ ...filters, brandId: v ?? "" })}
        />
        <FilterChip
          label={c.tax}
          options={TAX_CATEGORIES.map((v) => ({ value: v, label: t(taxCategoryKey(v)) }))}
          value={filters.tax || null}
          clearLabel={c.clear}
          onChange={(v) => set({ ...filters, tax: v === null ? "" : taxCategoryOf(v) })}
        />
        {isDefaultFilters(filters) ? null : (
          <button type="button" className="d-btn d-btn--text d-btn--sm" onClick={() => set(null)}>
            {c.clearFilters}
          </button>
        )}
      </div>
      {categories.failed || brands.failed ? (
        <p className="d-muted d-prod-note">{c.listsUnavailable}</p>
      ) : null}
    </section>
  );
}

function CodeCell({ c, product }: Readonly<{ c: ProductsCopy; product: CatalogProduct }>) {
  const code = rowCode(product);
  if (code.kind === "none") return <span className="d-muted">{c.noCode}</span>;
  return (
    <>
      <span className="d-sr">{code.kind === "sku" ? c.sku : c.barcode}: </span>
      <bdi dir="ltr" className="d-mono">
        {code.value}
      </bdi>
    </>
  );
}

function Row({
  c,
  product,
  storeInScope,
  selected,
  params,
}: Readonly<{
  c: ProductsCopy;
  product: CatalogProduct;
  storeInScope: boolean;
  selected: boolean;
  params: URLSearchParams;
}>) {
  const next = new URLSearchParams(params);
  next.set("sel", product.productId);
  const price = rowPrice(product, storeInScope);
  const view = storeInScope ? product.storeView : undefined;
  return (
    <tr data-sel={selected ? "" : undefined}>
      <td className="em d-prod-name">
        <Link
          className="d-prod-rowlink"
          data-prod-row={product.productId}
          to={{ search: `?${next.toString()}` }}
          replace
          aria-current={selected ? "true" : undefined}
        >
          <bdi dir="auto">{product.name}</bdi>
        </Link>
      </td>
      <td className="d-hide-sm d-prod-hide-split">
        <CodeCell c={c} product={product} />
      </td>
      <td className="d-hide-sm d-prod-hide-split">
        {product.categoryName ? <bdi>{product.categoryName}</bdi> : c.noCategory}
      </td>
      <td className="d-hide-sm d-prod-hide-md d-prod-hide-split">
        {product.brandName ? <bdi>{product.brandName}</bdi> : c.noBrand}
      </td>
      <td className="r d-prod-price">
        {price.known ? (
          <Price c={c} money={price.money} />
        ) : (
          <span className="d-muted">{c.notKnown}</span>
        )}
      </td>
      <td className="d-prod-status">
        <StatusPill c={c} status={product.status} />
      </td>
      {storeInScope ? (
        <td className="d-prod-avail">
          {view ? (
            <>
              <Availability c={c} enabled={view.effectiveActive} />
              {view.hasOverride ? <span className="d-prod-tag">{c.storeValue}</span> : null}
            </>
          ) : (
            <span className="d-muted">{c.notKnown}</span>
          )}
        </td>
      ) : null}
    </tr>
  );
}

function Foot({ c, list }: Readonly<{ c: ProductsCopy; list: CatalogListState }>) {
  const refused = list.inlineError?.kind === "rejected";
  return (
    <div className="d-tfoot d-prod-foot">
      <span className="d-muted">
        <span className="d-tnum">{c.loaded(list.rows.length)}</span>
        {" · "}
        {list.ended ? c.endOfList : c.moreExist}
      </span>
      {list.inlineError ? (
        <span className="d-prod-inline" role="alert">
          <span>{refused ? c.cursorRejected : c.nextFailed}</span>
          <button
            type="button"
            className="d-btn d-btn--sm"
            onClick={refused ? list.restart : list.retry}
          >
            {refused ? c.startAgain : c.retry}
          </button>
        </span>
      ) : null}
      {list.hasMore && !list.inlineError ? (
        <LoadMoreButton
          busy={list.isFetchingNextPage}
          onLoad={list.loadMore}
          label={c.loadMore}
          busyLabel={c.loadingMore}
        />
      ) : null}
    </div>
  );
}

function Table({
  c,
  list,
  storeInScope,
  sel,
  params,
}: Readonly<{
  c: ProductsCopy;
  list: CatalogListState;
  storeInScope: boolean;
  sel: string | null;
  params: URLSearchParams;
}>) {
  return (
    <Panel id="d-prod-cat-h" title={c.tCatalog}>
      <ScrollRegion caption={c.tCatalog}>
        <table className="d-table d-prod-table">
          <caption className="d-sr">{c.tCatalog}</caption>
          <thead>
            <tr>
              <th>{c.product}</th>
              <th className="d-hide-sm d-prod-hide-split">{c.code}</th>
              <th className="d-hide-sm d-prod-hide-split">{c.category}</th>
              <th className="d-hide-sm d-prod-hide-md d-prod-hide-split">{c.brand}</th>
              <th className="r">{storeInScope ? c.storePrice : c.price}</th>
              <th>{c.status}</th>
              {storeInScope ? <th>{c.availability}</th> : null}
            </tr>
          </thead>
          <tbody>
            {list.rows.map((p) => (
              <Row
                key={p.productId}
                c={c}
                product={p}
                storeInScope={storeInScope}
                selected={sel === p.productId}
                params={params}
              />
            ))}
          </tbody>
        </table>
      </ScrollRegion>
      <Foot c={c} list={list} />
    </Panel>
  );
}

function Body({
  c,
  list,
  filters,
  storeInScope,
  sel,
  params,
  set,
}: Readonly<{
  c: ProductsCopy;
  list: CatalogListState;
  filters: CatalogFilters;
  storeInScope: boolean;
  sel: string | null;
  params: URLSearchParams;
  set: SetFilters;
}>) {
  const clear = (
    <button type="button" className="d-btn d-btn--sm" onClick={() => set(null)}>
      {c.clearFilters}
    </button>
  );
  if (list.isLoading) return <Loading c={c} height={320} />;
  if (list.error) {
    return (
      <FailureView
        c={c}
        failure={list.error}
        retry={list.retry}
        rejected={
          <Message title={c.rejectedTitle} body={c.rejectedBody} alert>
            {clear}
          </Message>
        }
      />
    );
  }
  if (list.rows.length === 0 && list.ended) {
    return isDefaultFilters(filters) ? (
      <Message title={c.emptyTitle} body={c.emptyBody} />
    ) : (
      <Message title={c.filteredEmptyTitle} body={c.filteredEmptyBody}>
        {clear}
      </Message>
    );
  }
  return <Table c={c} list={list} storeInScope={storeInScope} sel={sel} params={params} />;
}

export function Catalog({ c, scope, scopeName }: Readonly<Props>): React.JSX.Element {
  const [params, setParams] = useSearchParams();
  const filters = filtersFromSearch(params);
  const errors = validateFilters(filters);
  const valid = Object.keys(errors).length === 0;
  const storeId = scope.activeStoreId;
  const list = useCatalogList(scope, valid ? buildListQuery(filters, storeId) : null);
  const sel = params.get("sel");
  const selected = sel ? list.rows.find((r) => r.productId === sel) : undefined;

  const set: SetFilters = (next, keepSel = null) => {
    const search = filtersToSearch(next ?? defaultFilters());
    if (keepSel) search.set("sel", keepSel);
    setParams(search, { replace: true });
  };
  const closeInspector = () => set(filters, null);

  return (
    <div className="d-stack">
      <Filters c={c} scope={scope} scopeName={scopeName} filters={filters} set={set} />
      {errors.q ? (
        <Message title={c.rejectedTitle} body={c.qTooLong} alert />
      ) : valid ? null : (
        <Message title={c.rejectedTitle} body={c.filterIdInvalid} alert>
          <button type="button" className="d-btn d-btn--sm" onClick={() => set(null)}>
            {c.clearFilters}
          </button>
        </Message>
      )}
      {valid ? (
        <div className={selected ? "d-split d-prod-split" : undefined}>
          <div className="d-stack">
            <Body
              c={c}
              list={list}
              filters={filters}
              storeInScope={storeId !== null}
              sel={selected ? sel : null}
              params={params}
              set={set}
            />
          </div>
          {selected ? (
            <Inspector
              key={selected.productId}
              c={c}
              product={selected}
              storeInScope={storeId !== null}
              onClose={closeInspector}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
