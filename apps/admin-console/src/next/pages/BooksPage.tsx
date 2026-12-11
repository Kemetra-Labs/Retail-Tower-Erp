import { useT } from "@/i18n";
import { useSaleScope } from "@/sales-core/useSales";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { Link, NavLink, useParams } from "react-router";
import { Refused, RefusedBody, STATE_OPTIONS } from "../books/Refused";
import { Repair } from "../books/Repair";
import { Sync } from "../books/Sync";
import { type BooksCopy, useBooksCopy } from "../books/copy";
import {
  BOOKS_VIEWS,
  type BooksView,
  booksAccess,
  booksReadsFor,
  booksViewOf,
  isBooksRead,
  stateFilterOf,
  storeFilterOf,
} from "../books/logic";
import { StoreFilter } from "../books/parts";
import { useCopy } from "../copy";
import { useShell } from "../frame/context";
import { allScopeLabel, scopeLabel } from "../frame/scopeLabel";
import { Ic } from "../icons";
import { type SetParams, useSetParams } from "../panel/useSetParams";
import { FilterSelect } from "../sales/writeParts";
import type { ScopeStoreRow } from "../types";
import { useScopedFreshness } from "../useScopedFreshness";
import { ClassicLinks, StaleBanners, useRefreshState, useWorkspaceTitle } from "../workspace";
import { NoAccessPage, WorkspaceHead } from "./parts";
import "../books/books.css";

/**
 * RT-1785 (Books B1) the Books workspace (RT-1746 plan, D1): Sync (default), Repair and Refused, on
 * existing Backend-Core reads and the classic screens' own role gates (owner, tenant_admin). The page
 * header (the one `<h1>`) lives here. The store filter is the shell's active store when one is
 * chosen, else `?store=` (a malformed value is never sent). Reads happen on view load, filter change,
 * Load more, opening a record and Refresh: never on a timer. Links, Reconcile (B2) and the writes
 * (W1-W3) come in later slices; until then their classic screens stay linked. Opening balances stay
 * classic (D2).
 */

const LABEL: Readonly<Record<BooksView, keyof BooksCopy>> = {
  sync: "tSync",
  repair: "tRepair",
  refused: "tRefused",
};

function Tabs({
  c,
  view,
  offered,
  links,
}: Readonly<{ c: BooksCopy; view: BooksView; offered: readonly BooksView[]; links: string[][] }>) {
  return (
    <nav className="d-tabs d-books-tabs" aria-label={c.views}>
      {offered.map((id) => (
        <NavLink key={id} to={`/next/books/${id}`} aria-current={view === id ? "page" : undefined}>
          {c[LABEL[id]] as string}
        </NavLink>
      ))}
      <ClassicLinks className="d-books-classic" label={c.classic} links={links} />
    </nav>
  );
}

function Filters({
  c,
  view,
  stores,
  store,
  state,
  set,
}: Readonly<{
  c: BooksCopy;
  view: BooksView;
  stores: readonly ScopeStoreRow[];
  store: ReturnType<typeof storeFilterOf>;
  state: ReturnType<typeof stateFilterOf>;
  set: SetParams;
}>) {
  const t = useT();
  if (store.fixed && view !== "refused") return null;
  return (
    <div className="d-books-filters">
      {store.fixed ? null : (
        <StoreFilter
          c={c}
          stores={stores}
          value={store.storeId}
          onChange={(v) => set({ store: v || null })}
        />
      )}
      {view === "refused" ? (
        <FilterSelect
          className="d-books-sel"
          label={c.stateFilter}
          value={state.valid && state.state ? state.state : "open"}
          onChange={(v) => set({ state: v === "open" ? null : v })}
          options={STATE_OPTIONS.map(([v, key]) => [v, t(key)] as const)}
        />
      ) : null}
    </div>
  );
}

/** `/next/books/refused/<ref>`: one refused sale on its own page (deep links from Today). */
function RefusedRecord({
  c,
  scope,
  quarantineRef,
  stores,
  storeId,
}: Readonly<{
  c: BooksCopy;
  scope: ReturnType<typeof useSaleScope>;
  quarantineRef: string;
  stores: readonly ScopeStoreRow[];
  storeId: string;
}>) {
  return (
    <section className="d-panel" aria-labelledby="d-books-rec-h">
      <div className="d-panel__h">
        <h2 id="d-books-rec-h">{c.itemTitle}</h2>
        <span className="m">
          <Link className="d-books-aside" to="/next/books/refused">
            <Ic name="arrow" size="sm" />
            {c.backToQueue}
          </Link>
        </span>
      </div>
      <div className="d-books-body d-books-record">
        <RefusedBody
          c={c}
          scope={scope}
          quarantineRef={quarantineRef}
          stores={stores}
          storeId={storeId}
        />
      </div>
    </section>
  );
}

/** The "Updated" time of what is shown: read again whenever the view or a filter changes. */
function useBooksFreshness(shown: string) {
  const isOwn = useMemo(() => booksReadsFor(shown), [shown]);
  return useScopedFreshness(isOwn);
}

export default function BooksPage(): React.JSX.Element {
  const shell = useCopy();
  const c = useBooksCopy();
  const { adapter } = useShell();
  const scope = useSaleScope();
  const qc = useQueryClient();
  const { view: urlView, item } = useParams();
  const [params, set] = useSetParams();
  const { readAt, fetching } = useBooksFreshness(
    [urlView, adapter.scope.storeId, params.get("store"), params.get("state")].join("|"),
  );
  const rs = useRefreshState(readAt, fetching);
  const stores = adapter.useStores();

  const access = booksAccess(scope.role);
  const offered = BOOKS_VIEWS.filter((v) => access[v]);
  const view = booksViewOf(urlView);
  const readable = access[view];
  useWorkspaceTitle(c.title, c[LABEL[view]] as string, readable);

  if (!readable) {
    return <NoAccessPage title={c.title} heading={c.noAccessTitle} body={c.noAccessBody} />;
  }

  const store = storeFilterOf(adapter.scope.storeId, params.get("store"));
  const state = stateFilterOf(params.get("state"));
  const refresh = () => void qc.invalidateQueries({ predicate: (q) => isBooksRead(q.queryKey) });
  const allowed = adapter.allowedPaths;
  const links = [
    ["/erp-connection/mappings", c.linkMappings, "/erp-connection"],
    ["/product-reconciliation", c.linkRecon, "/product-reconciliation"],
    ["/books-cutover", c.linkCutover, "/books-cutover"],
  ]
    .filter(([, , gate]) => allowed.has(gate as string))
    .map(([to, text]) => [to as string, text as string]);
  const scopeName = (store.fixed ? scopeLabel : allScopeLabel)(adapter.scope, shell).name;
  // A deeper path exists only for a refused sale's own page.
  const deep = item !== undefined;

  return (
    <>
      <WorkspaceHead
        c={c}
        scopeName={scopeName}
        showing={shell.showing}
        state={rs}
        readAt={readAt}
        onRefresh={refresh}
        fetching={fetching}
      />
      <Tabs c={c} view={view} offered={offered} links={links} />
      <div className="d-today-body">
        <StaleBanners c={c} refresh={refresh} state={rs} />
        {deep && view === "refused" ? (
          <RefusedRecord
            c={c}
            scope={scope}
            quarantineRef={item}
            stores={stores.rows}
            storeId={store.storeId}
          />
        ) : deep ? (
          <section className="d-panel">
            <div className="d-empty">
              <h3>{c.notAvailable}</h3>
            </div>
          </section>
        ) : (
          <>
            <Filters c={c} view={view} stores={stores.rows} store={store} state={state} set={set} />
            {view === "sync" ? (
              <Sync
                c={c}
                tenantId={scope.tenantId}
                storeId={store.storeId}
                valid={store.valid}
                stores={stores.rows}
                allowed={allowed}
              />
            ) : null}
            {view === "repair" ? (
              <Repair
                c={c}
                scope={scope}
                storeId={store.storeId}
                valid={store.valid}
                stores={stores.rows}
                params={params}
                set={set}
                allowed={allowed}
              />
            ) : null}
            {view === "refused" ? (
              <Refused
                c={c}
                scope={scope}
                storeId={store.storeId}
                valid={store.valid}
                stores={stores.rows}
                params={params}
                set={set}
                state={state.state}
                stateValid={state.valid}
              />
            ) : null}
          </>
        )}
      </div>
    </>
  );
}
