import { canReadLowStock } from "@/attention/lowStockLogic";
import { useOverviewSession } from "@/attention/useOverviewPanels";
import { canSeeSystemDetail } from "@/context/effectiveRole";
import { type Locale, useLocale } from "@/i18n";
import { canUseRedistribution } from "@/lib/redistributionLogic";
import { isStoreId } from "@/stock-core/stockDiscrepancyLogic";
import { useQueryClient } from "@tanstack/react-query";
import { NavLink, useParams } from "react-router";
import { useCopy } from "../copy";
import { useShell } from "../frame/context";
import { allScopeLabel, scopeLabel } from "../frame/scopeLabel";
import { CountRoutes } from "../stock/CountRoutes";
import { Counts } from "../stock/Counts";
import { DifferenceStore } from "../stock/DifferenceStore";
import { Differences } from "../stock/Differences";
import { LowStock } from "../stock/LowStock";
import { Redistribution } from "../stock/Redistribution";
import { RedistributionView } from "../stock/RedistributionView";
import { TransferView } from "../stock/TransferView";
import { Transfers } from "../stock/Transfers";
import { type StockCopy, useStockCopy } from "../stock/copy";
import { type CountsAudience, countsAudience } from "../stock/logic";
import { canSeeTransfers } from "../stock/transfersLogic";
import { isFetchingStock, useStockFreshness } from "../stock/useStockReads";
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
 * the existing permissions: Low stock, Differences, Counts, (RT-1755) Transfers and (RT-1758)
 * Redistribution. The page header (the one `<h1>`) lives
 * here. The tab in the URL always wins; with none, Low stock opens for everyone (D1). The ledger,
 * transfers, purchasing, rebalance, recalls, the Count Sessions switch and count review stay on the
 * current console, as role-gated links. RT-1753: a store's count sessions and capture live under
 * Counts (`/next/stock/counts/:storeId[/:sessionId]`). Reads happen on view load, Load more and Refresh: never on a
 * timer.
 */
const VIEWS = ["low", "diff", "counts", "transfers", "redistribution"] as const;
type View = (typeof VIEWS)[number];

function viewOf(urlView: string | undefined): View {
  return (VIEWS as readonly string[]).includes(urlView ?? "") ? (urlView as View) : "low";
}

interface Access {
  low: boolean;
  diff: boolean;
  counts: boolean;
  transfers: boolean;
  redistribution: boolean;
}

function Tabs({
  c,
  view,
  access,
  links,
}: Readonly<{ c: StockCopy; view: View; access: Access; links: string[][] }>) {
  const tabs: ReadonlyArray<readonly [View, string, boolean]> = [
    ["low", c.tLow, access.low],
    ["diff", c.tDiff, access.diff],
    ["counts", c.tCounts, access.counts],
    ["transfers", c.tTransfers, access.transfers],
    ["redistribution", c.tRedistribution, access.redistribution],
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
  if (p.sub !== undefined && view !== "counts") return <NotFound c={c} />;
  if (view === "redistribution" || view === "transfers") {
    return <RecordView c={c} view={view} item={item} locale={locale} />;
  }
  if (view === "low") return <LowStock c={c} productsLink={p.allowed.has("/catalog/products")} />;
  if (view === "diff") {
    if (!item) return <Differences c={c} locale={locale} />;
    return isStoreId(item) ? (
      <DifferenceStore c={c} storeId={item} locale={locale} />
    ) : (
      <NotFound c={c} />
    );
  }
  if (item) {
    return (
      <CountRoutes
        s={c}
        storeId={item}
        sessionId={p.sub}
        stores={p.stores}
        allowed={p.allowed}
        locale={locale}
      />
    );
  }
  return (
    <Counts
      c={c}
      audience={p.audience}
      stores={p.stores}
      activeStoreId={p.activeStoreId}
      allowed={p.allowed}
      locale={locale}
    />
  );
}

function useAccess(allowed: ReadonlySet<string>) {
  const role = useOverviewSession().role;
  const storeAccess = useStoreAccess();
  const audience = countsAudience(role, storeAccess);
  const access: Access = {
    low: canReadLowStock(role),
    diff: canSeeSystemDetail(role),
    counts: audience !== "none",
    // Where the current console's transfers are (the shell's `/inventory`), for the same roles.
    transfers: canSeeTransfers(role) && allowed.has("/inventory"),
    // RT-1758: owner or tenant_admin with every store (classic), where the shell offers the screen.
    redistribution:
      canUseRedistribution(role, storeAccess) && allowed.has("/inventory/redistribution"),
  };
  return { audience, access };
}

export default function StockPage(): React.JSX.Element {
  const shell = useCopy();
  const c = useStockCopy();
  const locale = useLocale();
  const { adapter } = useShell();
  const qc = useQueryClient();
  const { view: urlView, item, sub } = useParams();
  const { readAt, fetching } = useStockFreshness();
  const rs = useRefreshState(readAt, fetching);
  const { stale } = rs;
  const stores = adapter.useStores();
  const allowed = adapter.allowedPaths;
  const { audience, access } = useAccess(allowed);
  const view = viewOf(urlView);
  const label = {
    low: c.tLow,
    diff: c.tDiff,
    counts: c.tCounts,
    transfers: c.tTransfers,
    redistribution: c.tRedistribution,
  }[view];
  const readable = Object.values(access).some(Boolean);

  useWorkspaceTitle(c.title, label, readable);

  if (!readable) return <NoAccess c={c} title={c.noAccessTitle} body={c.noAccessBody} />;

  const refresh = () =>
    void qc.invalidateQueries({ predicate: (q) => isFetchingStock(q.queryKey) });
  const links = [
    ["/inventory", c.linkLedger],
    ["/purchasing", c.linkPurchasing],
    ["/tracking", c.linkTracking],
  ].filter(([to]) => allowed.has(to));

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
          />
        </div>
      </div>
    </>
  );
}
