import { canSeeSystemDetail } from "@/context/effectiveRole";
import { useLocale } from "@/i18n";
import { defaultRange } from "@/sales-core/dailyLogic";
import { useSaleScope } from "@/sales-core/useSales";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { NavLink, Navigate, useParams } from "react-router";
import { useCopy } from "../copy";
import { useShell } from "../frame/context";
import { scopeLabel } from "../frame/scopeLabel";
import { InsightsDaily } from "../insights/Daily";
import { InsightsHome } from "../insights/Home";
import { InsightsPosting } from "../insights/Posting";
import { InsightsStores } from "../insights/Stores";
import { INSIGHTS_VIEWS, type InsightsView, VIEW_GATE, insightsViewOf } from "../insights/catalog";
import { type InsightsCopy, useInsightsCopy } from "../insights/copy";
import { isFetchingInsights, useInsightsFreshness } from "../insights/useInsightsFreshness";
import { ClassicLinks, StaleBanners, useRefreshState, useWorkspaceTitle } from "../workspace";
import { WorkspaceHead } from "./parts";
import "../insights/insights.css";

/**
 * RT-1781 the Insights workspace (RT-1748 design record). The home lists the reports and review
 * screens the member may open; By day is the full daily received-sales report. Each view carries the
 * classic screen's own gate through `adapter.allowedPaths` (VNext adds no permission logic). Reads
 * happen on view load, period apply and Refresh: never on a timer. `/reports` and the classic report
 * screens stay until RT-1727 and RT-1750 (D8).
 */
function Tabs({
  c,
  view,
  allowed,
}: Readonly<{ c: InsightsCopy; view: InsightsView; allowed: ReadonlySet<string> }>) {
  const label = viewLabels(c);
  const shown = INSIGHTS_VIEWS.filter((v) => v === "home" || allowed.has(VIEW_GATE[v]));
  const links = allowed.has("/reports") ? [["/reports", c.linkReports]] : [];
  return (
    <nav className="d-tabs d-ins-tabs" aria-label={c.views}>
      {shown.map((v) => (
        <NavLink
          key={v}
          to={v === "home" ? "/next/insights" : `/next/insights/${v}`}
          end
          aria-current={view === v ? "page" : undefined}
        >
          {label[v]}
        </NavLink>
      ))}
      <ClassicLinks className="d-ins-classic" label={c.classic} links={links} />
    </nav>
  );
}

function viewLabels(c: InsightsCopy): Readonly<Record<InsightsView, string>> {
  return { home: c.tHome, daily: c.tDaily, stores: c.tStores, posting: c.tPosting };
}

function NoView({ c }: Readonly<{ c: InsightsCopy }>): React.JSX.Element {
  return (
    <section className="d-panel">
      <div className="d-empty">
        <h3>{c.noAccessTitle}</h3>
        <p>{c.viewNoAccess}</p>
      </div>
    </section>
  );
}

/** The scope's suggested today: the later of UTC and this device's day (the RT-1729 rule). */
function useToday(clock: number): string {
  return useMemo(() => {
    const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // `clock` only forces a new "today" after Refresh.
    void clock;
    return defaultRange(device ? ["UTC", device] : ["UTC"]).to;
  }, [clock]);
}

export default function InsightsPage(): React.JSX.Element {
  const shell = useCopy();
  const c = useInsightsCopy();
  const locale = useLocale();
  const { adapter } = useShell();
  const scope = useSaleScope();
  const qc = useQueryClient();
  const { view: urlView } = useParams();
  const [clock, setClock] = useState(0);
  const today = useToday(clock);
  const { readAt, fetching } = useInsightsFreshness();
  const rs = useRefreshState(readAt, fetching);
  const allowed = adapter.allowedPaths;
  const view = insightsViewOf(urlView);
  const open = view === "home" || allowed.has(VIEW_GATE[view]);

  useWorkspaceTitle(c.title, viewLabels(c)[view], true);

  // An unknown view is a stale link: the home.
  if (urlView !== undefined && urlView !== view) return <Navigate to="/next/insights" replace />;

  const refresh = () => {
    setClock((n) => n + 1);
    void qc.invalidateQueries({ predicate: (q) => isFetchingInsights(q.queryKey) });
  };
  return (
    <>
      <WorkspaceHead
        c={c}
        showing={shell.showing}
        scopeName={scopeLabel(adapter.scope, shell).name}
        readAt={view === "home" ? null : readAt}
        state={rs}
        fetching={fetching}
        onRefresh={refresh}
      />
      <Tabs c={c} view={view} allowed={allowed} />
      <div className="d-today-body">
        <StaleBanners c={c} state={rs} refresh={refresh} />
        {view === "home" ? <InsightsHome c={c} allowed={allowed} /> : null}
        {view === "daily" && open ? (
          <InsightsDaily
            c={c}
            scope={scope}
            sys={canSeeSystemDetail(scope.role)}
            storeName={adapter.scope.storeName}
            today={today}
            locale={locale}
          />
        ) : null}
        {view === "stores" && open ? (
          <InsightsStores
            c={c}
            tenantId={scope.tenantId}
            today={today}
            locale={locale}
            ask={adapter.salesAsk}
            storeLinks={allowed.has("/stores")}
          />
        ) : null}
        {view === "posting" && open ? (
          <InsightsPosting
            c={c}
            scope={scope}
            today={today}
            locale={locale}
            repair={allowed.has("/sales-needing-repair")}
            storeName={adapter.scope.storeName}
          />
        ) : null}
        {open ? null : <NoView c={c} />}
      </div>
    </>
  );
}
