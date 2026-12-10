import { canManageBrands } from "@/catalog-core/brandLogic";
import { type BrandListState, useCatalogBrands } from "@/catalog-core/useBrands";
import type { CatalogScope } from "@/catalog-core/useCatalog";
import { useLocale, useT } from "@/i18n";
import type { CatalogBrand } from "@/lib/brand-queries";
import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router";
import { SavedToast, type ToastNote } from "../panel/Toast";
import { usePanelDraft } from "../panel/draft";
import { type PanelFocus, usePanel } from "../panel/usePanel";
import { ScrollRegion } from "../table";
import { dateTimeLabel } from "../today/format";
import { Panel } from "../today/parts";
import { Button } from "../ui";
import { CreateBrandSheet, RenameBrandSheet } from "./BrandSheet";
import {
  BRAND_NEW,
  brandById,
  brandProductsPath,
  brandReadKind,
  filterBrands,
  isBrandPanel,
  renameIdOf,
  renameValue,
} from "./brandsLogic";
import type { ProductsCopy } from "./copy";
import { FailureView, Loading, Message } from "./parts";

/**
 * RT-1743 (S5) the Brands view of the Products workspace (RT-1734 D1, D6), on the existing brand
 * read and commands (RT-1334). The list is the tenant's whole non-retired set, by name: a search
 * over it is local, and its count is the real count. A brand's name opens the Catalog filtered to
 * it. Owner and tenant admin add and rename brands in the workspace's side sheet (`?panel`), so
 * Back, unsaved changes and focus behave as on the product page (RT-1744). There is no retire,
 * delete, merge or product count in the contract, so none is offered. One read: the list, shared
 * with the Catalog's brand filter.
 */
interface Props {
  c: ProductsCopy;
  scope: CatalogScope;
}

const HEADING = "d-brands-h";
const NEW_OPENER = "d-brand-new";
const renameOpener = (brandId: string) => `d-brand-rn-${brandId}`;

function Search({
  c,
  query,
  onQuery,
}: Readonly<{ c: ProductsCopy; query: string; onQuery: (q: string) => void }>) {
  return (
    <form
      className="d-prod-search"
      // A local filter, not unsaved work: the shell's leave guard ignores it.
      data-dirty-guard="off"
      onSubmit={(e) => e.preventDefault()}
    >
      <label className="d-input d-input--search">
        <span className="d-sr">{c.bSearch}</span>
        <input
          type="search"
          value={query}
          placeholder={c.bSearch}
          dir="auto"
          autoComplete="off"
          onChange={(e) => onQuery(e.target.value)}
        />
      </label>
      {query === "" ? null : (
        <button type="button" className="d-btn d-btn--text d-btn--sm" onClick={() => onQuery("")}>
          {c.searchClear}
        </button>
      )}
    </form>
  );
}

function Row({
  brand,
  manage,
  onRename,
}: Readonly<{ brand: CatalogBrand; manage: boolean; onRename: (id: string) => void }>) {
  const t = useT();
  const locale = useLocale();
  return (
    <tr>
      <td>
        <Link className="d-prod-rowlink" to={brandProductsPath(brand.brandId)}>
          <bdi dir="auto">{brand.name}</bdi>
        </Link>
      </td>
      <td className="d-hide-sm">
        <span className="d-num">{dateTimeLabel(brand.updatedAt, locale)}</span>
      </td>
      {manage ? (
        <td className="d-brands-act">
          <Button
            id={renameOpener(brand.brandId)}
            size="sm"
            variant="quiet"
            aria-label={t("brands.list.renameLabel", { name: brand.name })}
            onClick={() => onRename(brand.brandId)}
          >
            {t("brands.list.rename")}
          </Button>
        </td>
      ) : null}
    </tr>
  );
}

function Table({
  c,
  shown,
  all,
  manage,
  onRename,
}: Readonly<{
  c: ProductsCopy;
  shown: readonly CatalogBrand[];
  all: number;
  manage: boolean;
  onRename: (id: string) => void;
}>) {
  const t = useT();
  return (
    <Panel id={HEADING} title={c.tBrands}>
      <ScrollRegion caption={t("brands.list.caption")}>
        <table className="d-table d-prod-table">
          <caption className="d-sr">{t("brands.list.caption")}</caption>
          <thead>
            <tr>
              <th>{t("brands.list.col.name")}</th>
              <th className="d-hide-sm">{t("brands.list.col.updated")}</th>
              {manage ? <th className="d-brands-act">{t("brands.list.col.actions")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {shown.map((b) => (
              <Row key={b.brandId} brand={b} manage={manage} onRename={onRename} />
            ))}
          </tbody>
        </table>
      </ScrollRegion>
      <div className="d-tfoot d-prod-foot">
        <span className="d-muted d-num" aria-live="polite">
          {c.bShown(shown.length, all)}
        </span>
      </div>
    </Panel>
  );
}

/** What the list area shows: a state in words, or the table. */
function Body({
  c,
  list,
  query,
  onQuery,
  manage,
  onRename,
}: Readonly<{
  c: ProductsCopy;
  list: BrandListState;
  query: string;
  onQuery: (q: string) => void;
  manage: boolean;
  onRename: (id: string) => void;
}>): React.JSX.Element {
  const t = useT();
  if (list.isLoading) return <Loading c={c} height={240} />;
  if (list.failure) {
    const failure = { kind: brandReadKind(list.failure.status), requestId: list.failure.requestId };
    return <FailureView c={c} failure={failure} retry={list.retry} />;
  }
  if (list.brands.length === 0) {
    return <Message title={c.bEmptyTitle} body={t("brands.list.empty")} />;
  }
  const shown = filterBrands(list.brands, query);
  if (shown.length === 0) {
    return (
      <Message title={c.bNoMatchTitle} body={c.bNoMatchBody}>
        <button type="button" className="d-btn d-btn--sm" onClick={() => onQuery("")}>
          {c.searchClear}
        </button>
      </Message>
    );
  }
  return <Table c={c} shown={shown} all={list.brands.length} manage={manage} onRename={onRename} />;
}

/**
 * Focus after a sheet closes: its opener (the Add button, the brand's Rename), else the list's
 * heading, else the Add button (a brand filtered out of view).
 */
function useBrandFocus(brands: readonly CatalogBrand[]): PanelFocus {
  return useMemo(() => {
    const map: PanelFocus = { [BRAND_NEW]: { opener: NEW_OPENER, fallback: HEADING } };
    for (const b of brands) {
      const to = { opener: renameOpener(b.brandId), fallback: NEW_OPENER };
      // A linked id may differ in case from the list's (it is matched without case).
      for (const id of [b.brandId, b.brandId.toLowerCase(), b.brandId.toUpperCase()]) {
        map[renameValue(id)] = to;
      }
    }
    return map;
  }, [brands]);
}

function useToast(): { toast: ToastNote | null; note: (text: string) => void; clear: () => void } {
  const [toast, setToast] = useState<ToastNote | null>(null);
  const clear = useCallback(() => setToast(null), []);
  const note = (text: string) => setToast((x) => ({ text, seq: (x?.seq ?? 0) + 1 }));
  return { toast, note, clear };
}

function Sheets({
  c,
  tenantId,
  list,
  panel,
  draft,
  note,
}: Readonly<{
  c: ProductsCopy;
  tenantId: string;
  list: BrandListState;
  panel: ReturnType<typeof usePanel>;
  draft: ReturnType<typeof usePanelDraft>;
  note: (text: string) => void;
}>): React.JSX.Element | null {
  const value = panel.panel;
  if (value === BRAND_NEW) {
    return (
      <CreateBrandSheet
        c={c}
        tenantId={tenantId}
        draft={draft}
        panel={value}
        onClose={panel.close}
        onSaved={() => {
          note(c.bCreated);
          panel.close();
        }}
      />
    );
  }
  const brandId = renameIdOf(value);
  if (value === null || brandId === null) return null;
  return (
    <RenameBrandSheet
      // A new brand id is a new form (its own draft and its own snapshot).
      key={value}
      c={c}
      tenantId={tenantId}
      draft={draft}
      panel={value}
      brand={brandById(list.brands, brandId)}
      loading={list.isLoading}
      failed={list.failed}
      retry={list.retry}
      onClose={panel.close}
      onSaved={() => {
        note(c.bRenamed);
        panel.close();
      }}
    />
  );
}

export function Brands({ c, scope }: Readonly<Props>): React.JSX.Element {
  const t = useT();
  const list = useCatalogBrands(scope.tenantId);
  const manage = canManageBrands(scope.role) && scope.tenantId !== null;
  const [query, setQuery] = useState("");
  // A linked form gets its own history entry only when it will show: by role and form kind, never
  // by whether the list (not read yet) holds the brand (RT-1744).
  const shows = (v: string) => manage && isBrandPanel(v);
  const panel = usePanel(useBrandFocus(list.brands), shows);
  const draft = usePanelDraft(panel, shows);
  const toast = useToast();

  if (scope.tenantId === null) {
    // The read is not made without a tenant: never shown as an empty list.
    return <Message title={c.bScopeTitle} body={t("brands.list.scopePrompt")} />;
  }
  const open = (id: string) => panel.open(renameValue(id));
  return (
    <>
      <section className="d-panel d-prod-filters d-brands-bar" aria-label={c.tBrands}>
        <Search c={c} query={query} onQuery={setQuery} />
        {manage ? (
          <Button id={NEW_OPENER} variant="primary" onClick={() => panel.open(BRAND_NEW)}>
            {t("brands.list.create")}
          </Button>
        ) : null}
      </section>
      <Body c={c} list={list} query={query} onQuery={setQuery} manage={manage} onRename={open} />
      {manage && panel.panel && isBrandPanel(panel.panel) ? (
        <Sheets
          c={c}
          tenantId={scope.tenantId}
          list={list}
          panel={panel}
          draft={draft}
          note={toast.note}
        />
      ) : null}
      <SavedToast note={toast.toast} onDone={toast.clear} />
    </>
  );
}
