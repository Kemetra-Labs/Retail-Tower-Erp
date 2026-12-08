/**
 * RT-993 Overview v4 (DESIGN.md §12.4, D-V7; board «✓ المعتمد · نظرة عامة v9»):
 * the greeting header with Refresh and the pipeline rail under it; a main
 * column with the receipt row, the trend beside today's posting ring, and the
 * latest sales; a side column with quick actions, the attention list and the
 * «قريبًا» frames. The reads are RT-970's, unchanged in kind.
 *
 * Modern concept 1/6: the quick-actions bar and the smart insight move to the
 * top of the main column (rules 2 and 4) — the actions are the same four
 * destinations the side column listed, and the insight is computed from the
 * reads already on the page (`SmartInsight.tsx`). The side column keeps the
 * attention list, the stores-today frame and low stock.
 *
 * RT-970 Overview v2 (owner-approved canvas «المختار · A + مسار C», 2026-10-30):
 * the page header with Refresh, then the KPI ledger strip, the pipeline strip,
 * the 14-day trend beside the attention list, and the latest sales. Every
 * figure is an existing read (`useGlancePanels.ts`); nothing new is asked of
 * Backend-Core. Note: the latest-sales read is `consoleListSales`, which
 * records a `console_sales.listed` audit event per load and Refresh, as the
 * Sales screen does.
 *
 * RT-559 the Overview's panels under the scope line (spec 009 v1: P-1…P-4).
 * Nothing renders and nothing is read without an active tenant (AC-2). Reads
 * happen on load and on scope change (the shell remounts the route per scope,
 * and every key carries the scope), plus one manual refresh (NG-7: no polling).
 * RT-820's per-store "today" rows (P-6) gave way to the KPI strip (RT-970).
 * Recent activity (P-5) is deferred until Backend-Core can leave read-only audits out (OD-009-3,
 * RT-567): owner and tenant_admin get a plain link to `/audit` instead (AC-10).
 */
import { ManagerSalesMount } from "@/ai-manager-sales/ManagerSalesMount";
import { canOpenAudit } from "@/attention/overviewLogic";
import { useActiveDevices, useGlanceSummary, useRecentSales } from "@/attention/useGlancePanels";
import { type OverviewSession, useOverviewSession } from "@/attention/useOverviewPanels";
import { OVERVIEW_KEY } from "@/attention/usePanelQuery";
import { PageHeader } from "@/components/PageHeader";
import { canSeeSystemDetail } from "@/context/effectiveRole";
import { useT } from "@/i18n";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { AttentionLedger } from "./AttentionLedger";
import { PostingPanel } from "./PostingPanel";
import { ReceiptRow } from "./ReceiptRow";
import { RecentSales } from "./RecentSales";
import { SaleRail } from "./SaleRail";
import { QuickActions, SideColumn } from "./SideColumn";
import { SmartInsight } from "./SmartInsight";
import { TrendPanel } from "./TrendPanel";
import "./overview.css";

/**
 * One manual re-read of every panel. While it runs the button stays focusable
 * (`aria-disabled`, not `disabled`, which would drop keyboard focus) and ignores
 * presses; a polite status line announces it.
 */
export function OverviewRefreshButton({
  onRefresh,
}: Readonly<{ onRefresh: () => void }>): React.JSX.Element {
  const t = useT();
  const fetching = useIsFetching({ queryKey: OVERVIEW_KEY }) > 0;
  const refresh = () => {
    if (!fetching) onRefresh();
  };
  return (
    <>
      <button
        type="button"
        className="btn-secondary overview__refresh"
        aria-disabled={fetching}
        onClick={refresh}
      >
        {fetching ? t("overview.refreshing") : t("overview.refresh")}
      </button>
      <output className="sr-only">{fetching ? t("overview.refreshing") : ""}</output>
    </>
  );
}

/**
 * The time the date-bound read (P-2's window) is computed from: load, then each
 * Refresh. The re-read runs after the new time commits, so a query whose key
 * moved (a new day's window) fetches once on its own, and an in-flight read is
 * joined rather than repeated; the old day's window is never re-read.
 *
 * Shared with the alerts screen: it reads the same panels under the same key.
 */
export function useOverviewRefresh(): { value: number; refresh: () => void } {
  const qc = useQueryClient();
  const [state, setState] = useState(() => ({ value: Date.now(), tick: 0 }));
  useEffect(() => {
    if (state.tick === 0) return;
    void qc.refetchQueries({ queryKey: OVERVIEW_KEY, type: "active" }, { cancelRefetch: false });
  }, [qc, state.tick]);
  const refresh = () => setState((s) => ({ value: Date.now(), tick: s.tick + 1 }));
  return { value: state.value, refresh };
}

function Panels({
  session,
  nowMs,
  scope,
  header,
}: Readonly<{
  session: OverviewSession;
  nowMs: number;
  scope: React.ReactNode;
  header: (rail: React.ReactNode) => React.ReactNode;
}>): React.JSX.Element {
  const t = useT();
  const showSystem = canSeeSystemDetail(session.role);
  const summary = useGlanceSummary(session, nowMs);
  const devices = useActiveDevices(session);
  const recent = useRecentSales(session, nowMs);
  return (
    <>
      {header(
        showSystem ? <SaleRail session={session} summary={summary} devices={devices} /> : null,
      )}
      <div className="overview">
        <div className="overview__main">
          <QuickActions role={session.role} className="overview__quick" />
          <SmartInsight session={session} summary={summary} />
          <ReceiptRow state={summary} scope={scope} />
          {showSystem ? (
            <div className="overview__charts">
              <TrendPanel state={summary} />
              <PostingPanel state={summary} />
            </div>
          ) : (
            <TrendPanel state={summary} />
          )}
          <RecentSales state={recent} showErp={showSystem} />
          {canOpenAudit(session.role) ? (
            <section className="section-panel" aria-labelledby="overview-audit">
              <div className="section-panel__head">
                <h2 id="overview-audit" className="section-panel__title">
                  {t("overview.audit.title")}
                </h2>
                <Link className="ledger__link glance-head-link" to="/audit">
                  {t("shell.nav.audit")}
                </Link>
              </div>
            </section>
          ) : null}
        </div>
        <SideColumn
          session={session}
          attention={<AttentionLedger session={session} nowMs={nowMs} allHref="/alerts" />}
        />
      </div>
      {/* RT-1541: default-OFF Manager Sales Ask/Explain; renders nothing unless flag and role allow. */}
      <ManagerSalesMount />
    </>
  );
}

export interface OverviewPanelsProps {
  /** The greeting `<h1>` (DESIGN.md §12.3), or the page name without a user name. */
  title: React.ReactNode;
  subtitle: React.ReactNode;
  /** The scope the figures cover: the active store's name, or all stores. */
  scope: React.ReactNode;
}

/** The page: header first; the panels only once a tenant is active (AC-2). */
export function OverviewPanels({
  title,
  subtitle,
  scope,
}: Readonly<OverviewPanelsProps>): React.JSX.Element {
  const t = useT();
  const session = useOverviewSession();
  const clock = useOverviewRefresh();
  const active = session.tenantId !== null;
  const header = (rail: React.ReactNode) => (
    <PageHeader
      title={title}
      documentTitle={t("shell.overview.title")}
      subtitle={subtitle}
      actions={active ? <OverviewRefreshButton onRefresh={clock.refresh} /> : null}
    >
      {rail}
    </PageHeader>
  );
  return (
    <div className="surface pl-scope pl-ops">
      {active ? (
        <Panels session={session} nowMs={clock.value} scope={scope} header={header} />
      ) : (
        header(null)
      )}
    </div>
  );
}
