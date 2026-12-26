import { canSeeSystemDetail } from "@/context/effectiveRole";
import { type MessageKey, useLocale, useT } from "@/i18n";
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
import { ByProduct } from "../sales/ByProduct";
import { ByStore } from "../sales/ByStore";
import { OfferView } from "../sales/OfferView";
import { Offers } from "../sales/Offers";
import { Payers } from "../sales/Payers";
import { Receipts } from "../sales/Receipts";
import { VoucherView } from "../sales/VoucherView";
import { Vouchers } from "../sales/Vouchers";
import { type SalesCopy, useSalesCopy } from "../sales/copy";
import { canSeeOffers } from "../sales/offersLogic";
import { canSeePayers } from "../sales/payersLogic";
import { isFetchingSales, useReadFreshness } from "../sales/useFreshness";
import { canSeeVouchers } from "../sales/vouchersLogic";
import { ClassicLinks, StaleBanners, useRefreshState } from "../workspace";
import { NoAccessPage, WorkspaceHead } from "./parts";
import "../sales/sales.css";

/**
 * RT-1729 the Sales & cash workspace (RT-1723 design record). Views of one workspace: By day, By
 * store, By product (RTV-167) and Receipts, on existing Backend-Core reads and the existing permissions. The page header
 * (the one `<h1>`) lives here. The tab in the URL always wins; with none, Receipts opens when one
 * store is in scope and By day otherwise (D7). Reads happen on view load, filter apply, Load more,
 * opening a record and Refresh: never on a timer. RT-1761 (W7) adds Vouchers (list, record page,
 * cancel and issue) and RT-1762 (W8) Payers (list and create), each for the roles its classic screen
 * serves; that classic link then goes.
 */
const VIEWS = ["day", "stores", "products", "receipts", "vouchers", "payers", "offers"] as const;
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
    ["products", c.tProducts],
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

type WriteView = "vouchers" | "payers" | "offers";

const FORBIDDEN: Readonly<Record<WriteView, MessageKey>> = {
  vouchers: "vouchers.errors.forbidden",
  payers: "payers.list.forbidden",
  offers: "offers.error.forbidden",
};

/** The Sales write views (RT-1761..1763): a view, its record page, or why it cannot open. */
function WriteBody({
  c,
  view,
  scope,
  item,
  locale,
  allowed,
}: Readonly<{
  c: SalesCopy;
  view: WriteView;
  scope: ReturnType<typeof useSaleScope>;
  item: string | undefined;
  locale: ReturnType<typeof useLocale>;
  allowed: boolean;
}>): React.JSX.Element {
  const t = useT();
  const empty = (title: string, body?: string) => (
    <section className="d-panel">
      <div className="d-empty">
        <h3>{title}</h3>
        {body ? <p>{body}</p> : null}
      </div>
    </section>
  );
  if (!allowed) {
    return empty(c.noAccessTitle, t(FORBIDDEN[view]));
  }
  if (view === "payers") {
    // Payers have no record page: a deeper link is a stale one.
    return item ? (
      empty(c.notFoundTitle)
    ) : (
      // A tenant switch starts clean: no held payer attempt (its key) carries over.
      <Payers key={scope.tenantId ?? ""} scope={scope} />
    );
  }
  if (view === "offers") {
    return item ? (
      <OfferView key={scope.tenantId ?? ""} scope={scope} offerId={item} locale={locale} />
    ) : (
      <Offers key={scope.tenantId ?? ""} scope={scope} locale={locale} />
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
  const access: Readonly<Record<WriteView, boolean>> = {
    vouchers: canSeeVouchers(scope.role, adapter.allowedPaths),
    payers: canSeePayers(scope.role, adapter.allowedPaths),
    offers: canSeeOffers(scope.role, adapter.allowedPaths),
  };
  const view = viewOf(urlView, single);
  // By store ranks every store of the caller's scope whatever the active store (the API takes no store
  // filter), so its header never names the active store.
  const scopeName = (view === "stores" ? allScopeLabel : scopeLabel)(adapter.scope, shell).name;
  const label = {
    day: c.tDay,
    stores: c.tStores,
    products: c.tProducts,
    receipts: c.tReceipts,
    vouchers: c.tVouchers,
    payers: c.tPayers,
    offers: c.tOffers,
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
    .filter(([to]) => !(to === "/vouchers" && access.vouchers))
    .filter(([to]) => !(to === "/payer-accounts" && access.payers))
    .filter(([to]) => !(to === "/offers" && access.offers))
    .filter(([to]) => adapter.allowedPaths.has(to));
  const extra: ReadonlyArray<readonly [View, string]> = (
    [
      ["vouchers", c.tVouchers],
      ["payers", c.tPayers],
      ["offers", c.tOffers],
    ] as const
  ).filter(([id]) => access[id]);
  const askOn = view === "day" || view === "stores";
  // RTV-56: By day carries the shift Ask under the sales Ask; no empty card when neither is given.
  const shiftAsk = view === "day" ? adapter.shiftAsk : undefined;
  const askSlot = shiftAsk ? (
    <>
      {adapter.salesAsk}
      {shiftAsk}
    </>
  ) : (
    adapter.salesAsk
  );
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
            {view === "products" ? (
              <ByProduct c={c} scope={scope} storeName={storeName} clock={clock} />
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
            {view === "vouchers" || view === "payers" || view === "offers" ? (
              <WriteBody
                c={c}
                view={view}
                scope={scope}
                item={item}
                locale={locale}
                allowed={access[view]}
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
          {askOn ? (
            <AskSlot slot={askSlot} label={shiftAsk ? c.askSalesAndShiftsLabel : c.askSlotLabel} />
          ) : null}
        </div>
      </div>
    </>
  );
}
