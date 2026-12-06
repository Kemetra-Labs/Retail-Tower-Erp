import { canSeeSystemDetail } from "@/context/effectiveRole";
import { useRateLimit } from "@/lib/useRateLimit";
import { defaultRange } from "@/sales-core/dailyLogic";
import { canReadSales } from "@/sales-core/saleLogic";
import { useSaleScope } from "@/sales-core/useSales";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link, NavLink, useParams } from "react-router";
import { useCopy } from "../copy";
import { useShell } from "../frame/context";
import { allScopeLabel, scopeLabel } from "../frame/scopeLabel";
import { Ic } from "../icons";
import { AskSlot } from "../sales/AskSlot";
import { ByDay } from "../sales/ByDay";
import { ByStore } from "../sales/ByStore";
import { Receipts } from "../sales/Receipts";
import { type SalesCopy, useSalesCopy } from "../sales/copy";
import { isFetchingSales, useReadFreshness } from "../sales/useFreshness";
import { timeLabel } from "../today/format";
import { useMinutesSince } from "../useMinutesSince";
import "../sales/sales.css";

/**
 * RT-1729 the Sales & cash workspace (RT-1723 design record). Three views, one workspace: By day, By
 * store and Receipts, on existing Backend-Core reads and the existing permissions. The page header
 * (the one `<h1>`) lives here. The tab in the URL always wins; with none, Receipts opens when one
 * store is in scope and By day otherwise (D7). Reads happen on view load, filter apply, Load more,
 * opening a record and Refresh: never on a timer.
 */
const VIEWS = ["day", "stores", "receipts"] as const;
type View = (typeof VIEWS)[number];

function Tabs({ c, view, links }: Readonly<{ c: SalesCopy; view: View; links: string[][] }>) {
  const tabs: ReadonlyArray<readonly [View, string]> = [
    ["day", c.tDay],
    ["stores", c.tStores],
    ["receipts", c.tReceipts],
  ];
  return (
    <nav className="d-tabs d-sales-tabs" aria-label={c.views}>
      {tabs.map(([id, text]) => (
        <NavLink key={id} to={`/next/sales/${id}`} aria-current={view === id ? "page" : undefined}>
          {text}
        </NavLink>
      ))}
      {links.length > 0 ? (
        <span className="d-sales-classic">
          <span className="d-muted">{c.classic}:</span>
          {links.map(([to, text]) => (
            <Link key={to} to={to}>
              {text}
              <Ic name="arrow" size="sm" flip />
            </Link>
          ))}
        </span>
      ) : null}
    </nav>
  );
}

function Banners({
  c,
  stale,
  minutes,
  rateActive,
  disabled,
  refresh,
}: Readonly<{
  c: SalesCopy;
  stale: boolean;
  minutes: number;
  rateActive: boolean;
  disabled: boolean;
  refresh: () => void;
}>) {
  return (
    <>
      {stale ? (
        <output className="d-linebanner d-linebanner--warn">
          <Ic name="info" />
          <span>{c.staleBanner(minutes)}</span>
          <span className="sp" />
          <button
            type="button"
            className="d-btn d-btn--sm"
            aria-disabled={disabled}
            onClick={() => !disabled && refresh()}
          >
            {c.refresh}
          </button>
        </output>
      ) : null}
      {rateActive ? (
        <output className="d-linebanner d-linebanner--warn">
          <Ic name="alert" />
          <span>{c.rateLimited}</span>
        </output>
      ) : null}
    </>
  );
}
const STALE_AFTER_MIN = 10;

/** The tab in the URL wins; with none, Receipts opens for one store and By day otherwise (D7). */
function viewOf(urlView: string | undefined, single: boolean): View {
  if ((VIEWS as readonly string[]).includes(urlView ?? "")) return urlView as View;
  return single ? "receipts" : "day";
}

function NoAccess({ c }: Readonly<{ c: SalesCopy }>) {
  return (
    <>
      <div className="d-wshead">
        <h1>{c.title}</h1>
      </div>
      <section className="d-panel">
        <div className="d-empty">
          <h3>{c.noAccessTitle}</h3>
          <p>{c.noAccessBody}</p>
        </div>
      </section>
    </>
  );
}

/** Nothing until a read has succeeded: a page that never loaded must not say when it was updated. */
function UpdatedAt({
  c,
  readAt,
  stale,
}: Readonly<{ c: SalesCopy; readAt: number | null; stale: boolean }>) {
  if (readAt === null) return null;
  return <span className={stale ? "d-crit" : undefined}>{c.updated(timeLabel(readAt))}</span>;
}

export default function SalesPage(): React.JSX.Element {
  const shell = useCopy();
  const c = useSalesCopy();
  const { adapter } = useShell();
  const scope = useSaleScope();
  const qc = useQueryClient();
  const rate = useRateLimit();
  const { view: urlView } = useParams();
  const [clock, setClock] = useState(0);
  const { readAt, fetching } = useReadFreshness();
  const minutes = useMinutesSince(readAt ?? Date.now());
  const stale = readAt !== null && minutes >= STALE_AFTER_MIN;
  const stores = adapter.useStores();
  const today = useMemo(() => {
    const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // `clock` only forces a new "today" after Refresh.
    void clock;
    return defaultRange(device ? ["UTC", device] : ["UTC"]).to;
  }, [clock]);

  const read = canReadSales(scope.role);
  const sys = canSeeSystemDetail(scope.role);
  const single = adapter.scope.storeId !== null;
  const view = viewOf(urlView, single);
  const refreshDisabled = fetching || rate.active;
  // By store ranks every store of the caller's scope whatever the active store (the API takes no store
  // filter), so its header never names the active store.
  const scopeName = (view === "stores" ? allScopeLabel : scopeLabel)(adapter.scope, shell).name;
  const label = { day: c.tDay, stores: c.tStores, receipts: c.tReceipts }[view];

  useEffect(() => {
    document.title = `${read ? `${c.title} · ${label}` : shell.noAccessTitle} · ${shell.previewTitle}`;
  }, [c.title, label, read, shell.noAccessTitle, shell.previewTitle]);

  if (!read) {
    return <NoAccess c={c} />;
  }

  const refresh = () => {
    setClock((n) => n + 1);
    void qc.invalidateQueries({ predicate: (q) => isFetchingSales(q.queryKey) });
  };
  const links = [
    ["/shift-closes", c.linkShifts],
    ["/offers", c.linkOffers],
    ["/vouchers", c.linkVouchers],
    ["/payer-accounts", c.linkPayers],
  ].filter(([to]) => adapter.allowedPaths.has(to));
  const askOn = view !== "receipts";
  const storeName = adapter.scope.storeName;

  return (
    <>
      <div className="d-wshead">
        <div>
          <h1>{c.title}</h1>
          <div className="sub">
            <span className="d-scopenote">
              {shell.showing}: <bdi>{scopeName}</bdi>
            </span>
            <UpdatedAt c={c} readAt={readAt} stale={stale} />
          </div>
        </div>
        <div className="act">
          <button
            type="button"
            className="d-btn d-today-refresh"
            aria-label={c.refresh}
            aria-disabled={refreshDisabled}
            onClick={() => !refreshDisabled && refresh()}
          >
            <Ic name="retry" />
            <span className="lbl">{fetching ? c.refreshing : c.refresh}</span>
          </button>
          <output className="d-sr">{fetching ? c.refreshing : ""}</output>
        </div>
      </div>
      <Tabs c={c} view={view} links={links} />
      <div className="d-today-body">
        <Banners
          c={c}
          stale={stale}
          minutes={minutes}
          rateActive={rate.active}
          disabled={refreshDisabled}
          refresh={refresh}
        />
        <div className={askOn ? "d-sales-grid" : undefined}>
          <div className="d-stack">
            {view === "day" ? (
              <ByDay c={c} scope={scope} sys={sys} storeName={storeName} clock={clock} />
            ) : null}
            {view === "stores" ? (
              <ByStore
                c={c}
                scope={scope}
                activeStoreId={adapter.scope.storeId}
                receiptsDate={today}
                clock={clock}
              />
            ) : null}
            {view === "receipts" ? (
              <Receipts
                c={c}
                scope={scope}
                sys={sys}
                stores={stores.rows}
                storesState={stores.state}
                storesRetry={stores.retry}
                today={today}
                allowed={adapter.allowedPaths}
              />
            ) : null}
          </div>
          {askOn ? <AskSlot slot={adapter.salesAsk} label={c.askSlotLabel} /> : null}
        </div>
      </div>
    </>
  );
}
