import { canSeeSystemDetail } from "@/context/effectiveRole";
import { useLocale, useT } from "@/i18n";
import { defaultRange } from "@/sales-core/dailyLogic";
import { canReadSales } from "@/sales-core/saleLogic";
import { useSaleScope } from "@/sales-core/useSales";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { NavLink, useParams } from "react-router";
import { useCopy } from "../copy";
import { useShell } from "../frame/context";
import { allScopeLabel, scopeLabel } from "../frame/scopeLabel";
import { AskSlot } from "../sales/AskSlot";
import { ByDay } from "../sales/ByDay";
import { ByStore } from "../sales/ByStore";
import { Receipts } from "../sales/Receipts";
import { VoucherView } from "../sales/VoucherView";
import { Vouchers } from "../sales/Vouchers";
import { type SalesCopy, useSalesCopy } from "../sales/copy";
import { isFetchingSales, useReadFreshness } from "../sales/useFreshness";
import { canSeeVouchers } from "../sales/vouchersLogic";
import { ClassicLinks, StaleBanners, useRefreshState } from "../workspace";
import { NoAccessPage, WorkspaceHead } from "./parts";
import "../sales/sales.css";

/**
 * RT-1729 the Sales & cash workspace (RT-1723 design record). Three views, one workspace: By day, By
 * store and Receipts, on existing Backend-Core reads and the existing permissions. The page header
 * (the one `<h1>`) lives here. The tab in the URL always wins; with none, Receipts opens when one
 * store is in scope and By day otherwise (D7). Reads happen on view load, filter apply, Load more,
 * opening a record and Refresh: never on a timer. RT-1761 (W7) adds Vouchers (list, record page,
 * cancel and issue), for the roles classic `/vouchers` serves; the classic link then goes.
 */
const VIEWS = ["day", "stores", "receipts", "vouchers"] as const;
type View = (typeof VIEWS)[number];

function Tabs({
  c,
  view,
  links,
  extra,
}: Readonly<{
  c: SalesCopy;
  view: View;
  links: string[][];
  extra: ReadonlyArray<readonly [View, string]>;
}>) {
  const tabs: ReadonlyArray<readonly [View, string]> = [
    ["day", c.tDay],
    ["stores", c.tStores],
    ["receipts", c.tReceipts],
    ...extra,
  ];
  return (
    <nav className="d-tabs d-sales-tabs" aria-label={c.views}>
      {tabs.map(([id, text]) => (
        <NavLink key={id} to={`/next/sales/${id}`} aria-current={view === id ? "page" : undefined}>
          {text}
        </NavLink>
      ))}
      <ClassicLinks className="d-sales-classic" label={c.classic} links={links} />
    </nav>
  );
}

/** The tab in the URL wins; with none, Receipts opens for one store and By day otherwise (D7). */
function viewOf(urlView: string | undefined, single: boolean): View {
  if ((VIEWS as readonly string[]).includes(urlView ?? "")) return urlView as View;
  return single ? "receipts" : "day";
}

/** Vouchers, its record page, or why the caller cannot open it. */
function VouchersView({
  c,
  scope,
  item,
  locale,
  allowed,
}: Readonly<{
  c: SalesCopy;
  scope: ReturnType<typeof useSaleScope>;
  item: string | undefined;
  locale: ReturnType<typeof useLocale>;
  allowed: boolean;
}>): React.JSX.Element {
  const t = useT();
  if (!allowed) {
    return (
      <section className="d-panel">
        <div className="d-empty">
          <h3>{c.noAccessTitle}</h3>
          <p>{t("vouchers.errors.forbidden")}</p>
        </div>
      </section>
    );
  }
  return item ? (
    <VoucherView scope={scope} voucherId={item} locale={locale} />
  ) : (
    <Vouchers scope={scope} locale={locale} />
  );
}

export default function SalesPage(): React.JSX.Element {
  const shell = useCopy();
  const c = useSalesCopy();
  const { adapter } = useShell();
  const scope = useSaleScope();
  const qc = useQueryClient();
  const { view: urlView, item } = useParams();
  const locale = useLocale();
  const [clock, setClock] = useState(0);
  const { readAt, fetching } = useReadFreshness();
  const rs = useRefreshState(readAt, fetching);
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
  const vouchers = canSeeVouchers(scope.role, adapter.allowedPaths);
  const view = viewOf(urlView, single);
  // By store ranks every store of the caller's scope whatever the active store (the API takes no store
  // filter), so its header never names the active store.
  const scopeName = (view === "stores" ? allScopeLabel : scopeLabel)(adapter.scope, shell).name;
  const label = {
    day: c.tDay,
    stores: c.tStores,
    receipts: c.tReceipts,
    vouchers: c.tVouchers,
  }[view];

  useEffect(() => {
    document.title = `${read ? `${c.title} · ${label}` : shell.noAccessTitle} · ${shell.previewTitle}`;
  }, [c.title, label, read, shell.noAccessTitle, shell.previewTitle]);

  if (!read) {
    return <NoAccessPage title={c.title} heading={c.noAccessTitle} body={c.noAccessBody} />;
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
  ]
    // A workspace view that replaces a classic screen drops its link.
    .filter(([to]) => !(to === "/vouchers" && vouchers))
    .filter(([to]) => adapter.allowedPaths.has(to));
  const extra: Array<readonly [View, string]> = vouchers ? [["vouchers", c.tVouchers]] : [];
  const askOn = view === "day" || view === "stores";
  const storeName = adapter.scope.storeName;

  return (
    <>
      <WorkspaceHead
        c={c}
        showing={shell.showing}
        scopeName={scopeName}
        readAt={readAt}
        state={rs}
        fetching={fetching}
        onRefresh={refresh}
      />
      <Tabs c={c} view={view} links={links} extra={extra} />
      <div className="d-today-body">
        <StaleBanners c={c} state={rs} refresh={refresh} />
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
            {view === "vouchers" ? (
              <VouchersView c={c} scope={scope} item={item} locale={locale} allowed={vouchers} />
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
