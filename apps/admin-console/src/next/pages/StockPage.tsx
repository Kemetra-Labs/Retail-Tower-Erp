import { canReadLowStock } from "@/attention/lowStockLogic";
import { useOverviewSession } from "@/attention/useOverviewPanels";
import { canSeeSystemDetail } from "@/context/effectiveRole";
import { type Locale, useLocale } from "@/i18n";
import { canManagePurchasing, canUseStorePurchasing } from "@/lib/purchasingLogic";
import { canUseRedistribution } from "@/lib/redistributionLogic";
import { canReadReorderSuggestions } from "@/lib/reorderSuggestionsLogic";
import { canReadInventory } from "@/stock-core/inventoryReadLogic";
import { isStoreId } from "@/stock-core/stockDiscrepancyLogic";
import { useQueryClient } from "@tanstack/react-query";
import { NavLink, useParams } from "react-router";
import { useCopy } from "../copy";
import { useShell } from "../frame/context";
import { allScopeLabel, scopeLabel } from "../frame/scopeLabel";
import { AskSlot } from "../sales/AskSlot";
import { CountRoutes } from "../stock/CountRoutes";
import { Counts } from "../stock/Counts";
import { DifferenceStore } from "../stock/DifferenceStore";
import { Differences } from "../stock/Differences";
import { LowStock } from "../stock/LowStock";
import { NotSelling } from "../stock/NotSelling";
import { OnHandRoutes, OnHandStores } from "../stock/OnHand";
import { Purchasing } from "../stock/Purchasing";
import { Redistribution } from "../stock/Redistribution";
import { RedistributionView } from "../stock/RedistributionView";
import { Reorder } from "../stock/Reorder";
import { TransferView } from "../stock/TransferView";
import { Transfers } from "../stock/Transfers";
import { WriteOffView } from "../stock/WriteOffView";
import { WriteOffs } from "../stock/WriteOffs";
import { type StockCopy, useStockCopy } from "../stock/copy";
import { type CountsAudience, countsAudience } from "../stock/logic";
import { sectionOf } from "../stock/purchasingPaths";
import { canSeeTransfers } from "../stock/transfersLogic";
import { isFetchingStock, isRefreshedAside, useStockFreshness } from "../stock/useStockReads";
import { useWriteOffsCopy } from "../stock/writeOffsCopy";
import { timeLabel } from "../today/format";
import type { ScopeStores } from "../types";
import { useStoreAccess } from "../useStoreAccess";
import {
  ClassicLinks,
  RefreshAction,
  StaleBanners,
  useRefreshState,
  useWorkspaceTitle,
} from "../workspace";
import "../stock/stock.css";

/**
 * RT-1733 the Stock workspace (RT-1724 design record). Three views on existing Backend-Core reads and
 * the existing permissions: Low stock, (RT-1841) Reorder, (RTV-143) Not selling, Differences, Counts, (RT-1755) Transfers and (RT-1758)
 * Redistribution. The page header (the one `<h1>`) lives
 * here. The tab in the URL always wins; with none, Low stock opens for everyone (D1). The ledger,
 * transfers, purchasing invoices and payments, rebalance, recalls and count review stay on the
 * current console, as role-gated links (the Count Sessions switch is in Organization › Features, RT-1750). RT-1753: a store's count sessions and capture live under
 * Counts (`/next/stock/counts/:storeId[/:sessionId]`). Reads happen on view load, Load more and Refresh: never on a
 * timer.
 */
const VIEWS = [
  "low",
  "reorder",
  "not-selling",
  "onhand",
  "diff",
  "counts",
  "transfers",
  "redistribution",
  "purchasing",
  "writeoffs",
] as const;
type View = (typeof VIEWS)[number];

function viewOf(urlView: string | undefined): View {
  return (VIEWS as readonly string[]).includes(urlView ?? "") ? (urlView as View) : "low";
}

interface Access {
  low: boolean;
  reorder: boolean;
  "not-selling": boolean;
  onhand: boolean;
  diff: boolean;
  counts: boolean;
  transfers: boolean;
  redistribution: boolean;
  purchasing: boolean;
  writeoffs: boolean;
}

function Tabs({
  c,
  view,
  access,
  links,
}: Readonly<{ c: StockCopy; view: View; access: Access; links: string[][] }>) {
  const writeOffsTab = useWriteOffsCopy().tab;
  const tabs: ReadonlyArray<readonly [View, string, boolean]> = [
    ["low", c.tLow, access.low],
    ["reorder", c.tReorder, access.reorder],
    ["not-selling", c.tNotSelling, access["not-selling"]],
    ["onhand", c.tOnHand, access.onhand],
    ["diff", c.tDiff, access.diff],
    ["counts", c.tCounts, access.counts],
    ["transfers", c.tTransfers, access.transfers],
    ["redistribution", c.tRedistribution, access.redistribution],
    ["purchasing", c.tPurchasing, access.purchasing],
    ["writeoffs", writeOffsTab, access.writeoffs],
  ];
  return (
    <nav className="d-tabs d-stock-tabs" aria-label={c.views}>
      {tabs
        .filter(([, , on]) => on)
        .map(([id, text]) => (
          <NavLink
            key={id}
            to={`/next/stock/${id}`}
            aria-current={view === id ? "page" : undefined}
          >
            {text}
          </NavLink>
        ))}
      <ClassicLinks className="d-stock-classic" label={c.classic} links={links} />
    </nav>
  );
}

function Heading({ c, children }: Readonly<{ c: StockCopy; children?: React.ReactNode }>) {
  return (
    <div className="d-wshead">
      <h1>{c.title}</h1>
      {children}
    </div>
  );
}

function NoAccess({ c, title, body }: Readonly<{ c: StockCopy; title: string; body: string }>) {
  return (
    <>
      <Heading c={c} />
      <section className="d-panel">
        <div className="d-empty">
          <h3>{title}</h3>
          <p>{body}</p>
        </div>
      </section>
    </>
  );
}

function NotFound({ c }: Readonly<{ c: StockCopy }>) {
  return (
    <section className="d-panel">
      <div className="d-empty">
        <h3>{c.storeNotFoundTitle}</h3>
        <p>{c.storeNotFoundBody}</p>
      </div>
    </section>
  );
}

interface BodyProps {
  c: StockCopy;
  view: View;
  item: string | undefined;
  sub: string | undefined;
  denied: boolean;
  audience: CountsAudience;
  stores: ScopeStores;
  activeStoreId: string | null;
  allowed: ReadonlySet<string>;
  locale: Locale;
  /** RT-1760: owners and tenant admins add and edit suppliers. */
  bills: boolean;
  /** RT-1841: the Reorder view links only to the tabs this member may open. */
  access: Access;
}

/** A list with record pages under it: Transfers (RT-1755) and Redistribution (RT-1758). */
function RecordView({
  c,
  view,
  item,
  locale,
}: Readonly<{
  c: StockCopy;
  view: "transfers" | "redistribution";
  item: string | undefined;
  locale: Locale;
}>): React.JSX.Element {
  if (view === "transfers") {
    return item ? (
      <TransferView s={c} transferId={item} locale={locale} />
    ) : (
      <Transfers s={c} locale={locale} />
    );
  }
  return item ? (
    <RedistributionView s={c} proposalId={item} locale={locale} />
  ) : (
    <Redistribution s={c} locale={locale} />
  );
}

/** RT-1759: a Purchasing section (receipts, returns or suppliers); any other segment is not a page. */
function PurchasingView({
  c,
  item,
  stores,
  manage,
}: Readonly<{ c: StockCopy; item: string | undefined; stores: ScopeStores; manage: boolean }>) {
  const section = sectionOf(item);
  return section ? (
    <Purchasing s={c} section={section} stores={stores} manage={manage} />
  ) : (
    <NotFound c={c} />
  );
}

/** RT-1806 S-B1: the stores in scope, or one store's locations and ledger. */
function OnHandView(p: Readonly<BodyProps>): React.JSX.Element {
  if (!p.item) return <OnHandStores c={p.c} stores={p.stores} activeStoreId={p.activeStoreId} />;
  return (
    <OnHandRoutes
      c={p.c}
      storeId={p.item}
      productId={p.sub}
      stores={p.stores}
      countsLink={p.audience !== "none"}
      allowed={p.allowed}
      locale={p.locale}
    />
  );
}

function DiffView({ c, item, locale }: Readonly<BodyProps>): React.JSX.Element {
  if (!item) return <Differences c={c} locale={locale} />;
  return isStoreId(item) ? (
    <DifferenceStore c={c} storeId={item} locale={locale} />
  ) : (
    <NotFound c={c} />
  );
}

function CountsView(p: Readonly<BodyProps>): React.JSX.Element {
  if (p.item) {
    return (
      <CountRoutes
        s={p.c}
        storeId={p.item}
        sessionId={p.sub}
        stores={p.stores}
        allowed={p.allowed}
        locale={p.locale}
      />
    );
  }
  return (
    <Counts
      c={p.c}
      audience={p.audience}
      stores={p.stores}
      activeStoreId={p.activeStoreId}
      allowed={p.allowed}
      locale={p.locale}
    />
  );
}

/** RTV-30: the list, or one request by its store and id. */
function WriteOffsView({ c, item, sub }: Readonly<BodyProps>): React.JSX.Element {
  if (!item) return <WriteOffs s={c} />;
  return sub && isStoreId(item) && isStoreId(sub) ? (
    <WriteOffView s={c} storeId={item} requestId={sub} />
  ) : (
    <NotFound c={c} />
  );
}

/** The views that are one list of products: Low stock, Reorder and (RTV-143) Not selling. */
const LIST_VIEWS: ReadonlySet<View> = new Set(["low", "reorder", "not-selling"]);

function ProductListView(p: Readonly<BodyProps>): React.JSX.Element {
  const { c, locale } = p;
  const counts = p.access.counts && p.allowed.has("/inventory");
  if (p.view === "reorder") {
    return (
      <Reorder
        c={c}
        locale={locale}
        purchasing={p.access.purchasing}
        transfers={p.access.transfers}
        counts={counts}
      />
    );
  }
  if (p.view === "not-selling") {
    return (
      <NotSelling
        c={c}
        locale={locale}
        counts={counts}
        writeOffs={p.access.writeoffs}
        allowed={p.allowed}
      />
    );
  }
  return <LowStock c={c} productsLink={p.allowed.has("/catalog/products")} />;
}

function ViewBody(p: Readonly<BodyProps>): React.JSX.Element {
  const { c, view, item, locale } = p;
  if (p.denied) {
    return (
      <section className="d-panel">
        <div className="d-empty">
          <h3>{c.diffNoAccessTitle}</h3>
          <p>{view === "diff" ? c.diffNoAccessBody : c.noAccessBody}</p>
        </div>
      </section>
    );
  }
  // Only counts (a session) and on hand (a product) have a page under a store.
  if (p.sub !== undefined && !["counts", "onhand", "writeoffs"].includes(view)) {
    return <NotFound c={c} />;
  }
  if (view === "writeoffs") return <WriteOffsView {...p} />;
  if (view === "redistribution" || view === "transfers") {
    return <RecordView c={c} view={view} item={item} locale={locale} />;
  }
  if (view === "purchasing") {
    return <PurchasingView c={c} item={item} stores={p.stores} manage={p.bills} />;
  }
  if (LIST_VIEWS.has(view)) return <ProductListView {...p} />;
  if (view === "onhand") return <OnHandView {...p} />;
  return view === "diff" ? <DiffView {...p} /> : <CountsView {...p} />;
}

/**
 * RTV-64: what the stock Ask panel is asked about, or null where it is not shown. A store page names
 * its store and a product page its product; a page that is not one of the caller's stores has no panel.
 */
function askPageOf(
  view: View,
  item: string | undefined,
  sub: string | undefined,
  stores: ScopeStores,
): { storeId: string | null; productId: string | null } | null {
  if (item === undefined) {
    return view === "low" || view === "reorder" || view === "onhand"
      ? { storeId: null, productId: null }
      : null;
  }
  if (view !== "onhand" || !stores.rows.some((row) => row.id === item)) return null;
  if (sub === undefined) return { storeId: item, productId: null };
  return isStoreId(sub) ? { storeId: item, productId: sub } : null;
}

function useAccess(allowed: ReadonlySet<string>) {
  const role = useOverviewSession().role;
  const storeAccess = useStoreAccess();
  const audience = countsAudience(role, storeAccess);
  const access: Access = {
    low: canReadLowStock(role),
    // RT-1841: the reorder read's roles (owner, tenant_admin, store_manager), as Low stock.
    reorder: canReadReorderSuggestions(role),
    // RTV-143: the not-selling read has the reorder read's roles.
    "not-selling": canReadReorderSuggestions(role),
    // RT-1806 S-B1: the inventory read roles, where the shell offers the classic inventory screens.
    onhand: canReadInventory(role) && allowed.has("/inventory"),
    diff: canSeeSystemDetail(role),
    counts: audience !== "none",
    // Where the current console's transfers are (the shell's `/inventory`), for the same roles.
    transfers: canSeeTransfers(role) && allowed.has("/inventory"),
    // RT-1758: owner or tenant_admin with every store (classic), where the shell offers the screen.
    redistribution:
      canUseRedistribution(role, storeAccess) && allowed.has("/inventory/redistribution"),
    // RT-1759: receipts and returns for the store roles, where the shell offers classic Purchasing.
    purchasing: canUseStorePurchasing(role) && allowed.has("/purchasing"),
    // RTV-30: the roles that read stock record and follow write-offs.
    writeoffs: canReadInventory(role) && allowed.has("/inventory"),
  };
  // Supplier invoices and payments stay classic (D1): only the roles that record them get the link.
  return { audience, access, bills: canManagePurchasing(role) };
}

/** The screens still on the current console, where the shell offers them. */
function classicLinks(c: StockCopy, allowed: ReadonlySet<string>, bills: boolean): string[][] {
  return [
    ["/inventory", c.linkLedger],
    ...(bills ? [["/purchasing/invoices", c.linkPurchasing]] : []),
    ["/tracking", c.linkTracking],
  ].filter(([to]) => allowed.has(to === "/purchasing/invoices" ? "/purchasing" : (to ?? "")));
}

export default function StockPage(): React.JSX.Element {
  const shell = useCopy();
  const c = useStockCopy();
  const writeOffsTab = useWriteOffsCopy().tab;
  const locale = useLocale();
  const { adapter } = useShell();
  const qc = useQueryClient();
  const { view: urlView, item, sub } = useParams();
  const { readAt, fetching } = useStockFreshness();
  const rs = useRefreshState(readAt, fetching);
  const { stale } = rs;
  const stores = adapter.useStores();
  const allowed = adapter.allowedPaths;
  const { audience, access, bills } = useAccess(allowed);
  const view = viewOf(urlView);
  const label = {
    low: c.tLow,
    reorder: c.tReorder,
    "not-selling": c.tNotSelling,
    onhand: c.tOnHand,
    diff: c.tDiff,
    counts: c.tCounts,
    transfers: c.tTransfers,
    redistribution: c.tRedistribution,
    purchasing: c.tPurchasing,
    writeoffs: writeOffsTab,
  }[view];
  const readable = Object.values(access).some(Boolean);

  useWorkspaceTitle(c.title, label, readable);

  if (!readable) return <NoAccess c={c} title={c.noAccessTitle} body={c.noAccessBody} />;

  const refresh = () =>
    void qc.invalidateQueries({
      predicate: (q) => isFetchingStock(q.queryKey) || isRefreshedAside(q.queryKey, q.state.status),
    });
  const askPage = access[view] ? askPageOf(view, item, sub, stores) : null;
  const links = classicLinks(c, allowed, bills);

  return (
    <>
      <Heading c={c}>
        <div className="sub">
          <span className="d-scopenote">
            {shell.showing}:{" "}
            <bdi>{(view === "diff" ? allScopeLabel : scopeLabel)(adapter.scope, shell).name}</bdi>
          </span>
          {readAt === null ? null : (
            <span className={stale ? "d-crit" : undefined}>{c.updated(timeLabel(readAt))}</span>
          )}
        </div>
        <RefreshAction
          refresh={refresh}
          refreshing={fetching}
          disabled={rs.disabled}
          label={c.refresh}
          busyLabel={c.refreshing}
        />
      </Heading>
      <Tabs c={c} view={view} access={access} links={links} />
      <div className="d-today-body">
        <StaleBanners c={c} state={rs} refresh={refresh} />
        <AskSlot slot={askPage && adapter.stockAsk?.(askPage)} label={c.askSlotLabel} />
        <div className="d-stack">
          <ViewBody
            c={c}
            view={view}
            item={item}
            sub={sub}
            denied={!access[view]}
            audience={audience}
            stores={stores}
            activeStoreId={adapter.scope.storeId}
            allowed={allowed}
            locale={locale}
            bills={bills}
            access={access}
          />
        </div>
      </div>
    </>
  );
}
