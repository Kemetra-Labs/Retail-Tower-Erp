import { useT } from "@/i18n";
import { useSaleScope } from "@/sales-core/useSales";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useMemo } from "react";
import { Link, NavLink, useParams } from "react-router";
import { ItemSetup } from "../books/ItemSetup";
import { Links } from "../books/Links";
import { Reconcile, RunResults } from "../books/Reconcile";
import { Refused, RefusedBody, STATE_OPTIONS } from "../books/Refused";
import { Repair } from "../books/Repair";
import { StockRun } from "../books/StockRun";
import { Sync } from "../books/Sync";
import { type BooksCopy, useBooksCopy } from "../books/copy";
import {
  BOOKS_VIEWS,
  type BooksView,
  TENANT_VIEWS,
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
import { AskSlot } from "../sales/AskSlot";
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
 * Load more, opening a record and Refresh: never on a timer. RT-1787 (B2) adds Links and Reconcile
 * (tenant-wide) and a run's results page; their writes come in W2 (RT-1789) and W3 (RT-1791).
 * Opening balances stay classic (D2). RTV-147 adds Item setup (tenant-wide).
 */

const LABEL: Readonly<Record<BooksView, keyof BooksCopy>> = {
  sync: "tSync",
  repair: "tRepair",
  refused: "tRefused",
  links: "tLinks",
  setup: "tSetup",
  reconcile: "tReconcile",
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
  // Links and Reconcile are tenant-wide: their own panels hold their filters.
  if (TENANT_VIEWS.has(view)) return null;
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
  allowed,
}: Readonly<{
  c: BooksCopy;
  scope: ReturnType<typeof useSaleScope>;
  quarantineRef: string;
  stores: readonly ScopeStoreRow[];
  storeId: string;
  allowed: ReadonlySet<string>;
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
          allowed={allowed}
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

interface BodyProps {
  /** RTV-120: a store-limited member reads the transit warehouse but cannot change it. */
  limited: boolean;
  c: BooksCopy;
  view: BooksView;
  item: string | undefined;
  scope: ReturnType<typeof useSaleScope>;
  store: ReturnType<typeof storeFilterOf>;
  state: ReturnType<typeof stateFilterOf>;
  stores: readonly ScopeStoreRow[];
  storesState: "loading" | "ready" | "error";
  params: URLSearchParams;
  set: SetParams;
  allowed: ReadonlySet<string>;
  /** RT-1850: the sync-doctor Ask panel of the Sync view, or nothing. */
  ask: ReactNode;
}

const reconOf = (scope: BodyProps["scope"]) => ({
  tenantId: scope.tenantId,
  tenantName: scope.tenantName,
  role: scope.role,
});

/** A deeper path: a refused sale's own page or a reconciliation run's results (product, or stock: RTV-41). */
function RecordPage(p: Readonly<BodyProps & { item: string }>): React.JSX.Element {
  if (p.view === "refused") {
    return (
      <RefusedRecord
        c={p.c}
        scope={p.scope}
        quarantineRef={p.item}
        stores={p.stores}
        storeId={p.store.storeId}
        allowed={p.allowed}
      />
    );
  }
  if (p.view === "reconcile") {
    return (
      <RunResults c={p.c} scope={reconOf(p.scope)} params={p.params} set={p.set} runId={p.item} />
    );
  }
  if (p.view === "sync") {
    return (
      <StockRun
        c={p.c}
        tenantId={p.scope.tenantId}
        runId={p.item}
        storeId={p.store.storeId}
        valid={p.store.valid}
        stores={p.stores}
        params={p.params}
        set={p.set}
        canRepair={booksAccess(p.scope.role).repair}
      />
    );
  }
  return (
    <section className="d-panel">
      <div className="d-empty">
        <h3>{p.c.notAvailable}</h3>
      </div>
    </section>
  );
}

/** What a queue view (Repair, Refused) takes from the page. */
const queueOf = (p: BodyProps) => ({
  c: p.c,
  scope: p.scope,
  storeId: p.store.storeId,
  valid: p.store.valid,
  stores: p.stores,
  params: p.params,
  set: p.set,
});

/** Each view under its filters. */
const VIEW_BODY: Readonly<Record<BooksView, (p: BodyProps) => React.JSX.Element>> = {
  sync: (p) => (
    <>
      <Sync
        c={p.c}
        tenantId={p.scope.tenantId}
        storeId={p.store.storeId}
        valid={p.store.valid}
        stores={p.stores}
        allowed={p.allowed}
        isOwner={p.scope.role === "owner"}
      />
      <AskSlot slot={p.ask} label={p.c.askSlotLabel} />
    </>
  ),
  repair: (p) => <Repair {...queueOf(p)} allowed={p.allowed} />,
  refused: (p) => (
    <Refused {...queueOf(p)} state={p.state.state} stateValid={p.state.valid} allowed={p.allowed} />
  ),
  links: (p) => (
    <Links
      c={p.c}
      tenantId={p.scope.tenantId}
      stores={p.stores}
      storesState={p.storesState}
      params={p.params}
      set={p.set}
      limited={p.limited}
    />
  ),
  setup: (p) =>
    p.scope.tenantId ? (
      <ItemSetup c={p.c} tenantId={p.scope.tenantId} params={p.params} set={p.set} />
    ) : (
      <p className="d-muted">{p.c.notAvailable}</p>
    ),
  reconcile: (p) => <Reconcile c={p.c} scope={reconOf(p.scope)} params={p.params} set={p.set} />,
};

/** What the page shows under its tabs: a record page, or the view with its filters. */
function BooksBody(p: Readonly<BodyProps>): React.JSX.Element {
  if (p.item !== undefined) return <RecordPage {...p} item={p.item} />;
  return (
    <>
      <Filters
        c={p.c}
        view={p.view}
        stores={p.stores}
        store={p.store}
        state={p.state}
        set={p.set}
      />
      {VIEW_BODY[p.view](p)}
    </>
  );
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
    [
      urlView,
      item,
      adapter.scope.storeId,
      params.get("store"),
      params.get("state"),
      params.get("class"),
      params.get("status"),
      params.get("reason"),
    ].join("|"),
  );
  const rs = useRefreshState(readAt, fetching);
  const stores = adapter.useStores();

  const access = booksAccess(scope.role, adapter.scope.limited);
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
    ["/product-reconciliation", c.linkRecon, "/product-reconciliation"],
    ["/books-cutover", c.linkCutover, "/books-cutover"],
  ]
    .filter(([, , gate]) => allowed.has(gate as string))
    .map(([to, text]) => [to as string, text as string]);
  // Links and Reconcile are tenant-wide: the header names all stores even when the shell fixes one.
  const scoped = store.fixed && !TENANT_VIEWS.has(view);
  const scopeName = (scoped ? scopeLabel : allScopeLabel)(adapter.scope, shell).name;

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
        <BooksBody
          c={c}
          limited={adapter.scope.limited}
          view={view}
          item={item}
          scope={scope}
          store={store}
          state={state}
          stores={stores.rows}
          storesState={stores.state}
          params={params}
          set={set}
          allowed={allowed}
          ask={adapter.booksAsk?.({ storeId: store.storeId, valid: store.valid }) ?? null}
        />
      </div>
    </>
  );
}
