import type { PageCount } from "@/attention/overviewLogic";
import {
  type OverviewSession,
  type StockPanel,
  useForceClosedPanel,
  useReadinessPanel,
  useShiftPanel,
  useStockPanel,
  useUnknownItemsPanel,
} from "@/attention/useOverviewPanels";
import type { PanelState } from "@/attention/usePanelQuery";
/**
 * RT-559 attention ledger (spec 009 P-1…P-4, §7 "Precision Ledger"). One row
 * per domain with work waiting in the current scope: label, count or state,
 * and a link to the screen that owns the work. The ledger links; it never acts.
 *
 * Each row owns its loading / error / Unknown state (§6.4), and a refused panel
 * renders no row at all (§6.2). P-1 is one row per store, with the stock
 * screen's own snapshot words (Unknown stays Unknown, AC-4).
 *
 * RT-970: the canvas list in a section panel. Each row leads with a dot whose
 * tone reinforces what the words already say (work waiting, failed, quiet);
 * the text carries the meaning, never the dot alone.
 */
import { loadFailureDetail } from "@/components/loadFailureCopy";
import { DateTime, type MessageKey, useT } from "@/i18n";
import type { StoreNegativeOnHandSummary } from "@/lib/stock-discrepancy-queries";
import {
  asOfTime,
  negativeCountLabel,
  statusView,
} from "@/stock-discrepancies/stockDiscrepancyLogic";
import { useId } from "react";
import { Link } from "react-router";

interface RowLink {
  to: string;
  text: string;
}

/** The dot's tone: work waiting, a failed read, or nothing to act on. */
type RowTone = "attention" | "danger" | "quiet";

function toneOf(state: PanelState<unknown>, hasWork: boolean): RowTone {
  if (state.status === "error") return "danger";
  return state.status === "ready" && hasWork ? "attention" : "quiet";
}

function LedgerRow({
  label,
  link,
  tone,
  children,
}: Readonly<{
  label: string;
  link: RowLink;
  tone: RowTone;
  children: React.ReactNode;
}>): React.JSX.Element {
  // Links repeat ("View store discrepancies" per store): the row label describes each one.
  const labelId = useId();
  return (
    <li className="ledger__row">
      <span className={`ledger__dot ledger__dot--${tone}`} aria-hidden="true" />
      <span id={labelId} className="ledger__label">
        {label}
      </span>
      <span className="ledger__value">{children}</span>
      <Link className="ledger__link" to={link.to} aria-describedby={labelId}>
        {link.text}
      </Link>
    </li>
  );
}

/** The value cell while a read is not ready: an indicator, or a notice with retry. */
function PendingValue({
  state,
}: Readonly<{
  state: Exclude<PanelState<unknown>, { status: "ready" | "hidden" }>;
}>): React.JSX.Element {
  const t = useT();
  if (state.status === "loading") {
    return (
      <span className="ledger__pending" aria-busy="true">
        <span className="spinner" aria-hidden="true" />
        {t("overview.row.loading")}
      </span>
    );
  }
  return (
    <span className="ledger__error" role="alert">
      {t("overview.row.failed")} {loadFailureDetail(t, state.failure)}
      {state.requestId ? (
        <span className="glance-error__ref">
          {t.rich("components.banner.requestRef", { id: <bdi dir="ltr">{state.requestId}</bdi> })}
        </span>
      ) : null}
      {state.failure.retryable ? (
        <button type="button" className="btn-secondary ledger__retry" onClick={state.retry}>
          {t("overview.row.retry")}
        </button>
      ) : null}
    </span>
  );
}

function CountValue({
  count,
  noun,
}: Readonly<{ count: PageCount; noun: MessageKey }>): React.JSX.Element {
  const t = useT();
  switch (count.kind) {
    case "exact":
      return (
        <span className="ledger__count">
          {t("overview.count.exact", { noun: t(noun), count: count.count })}
        </span>
      );
    case "atLeast":
      return (
        <span className="ledger__count">
          {t("overview.count.atLeast", { noun: t(noun), count: count.count })}
        </span>
      );
    case "none":
      return <span className="ledger__quiet">{t("overview.count.none")}</span>;
    default:
      return <span className="ledger__quiet">{t("overview.count.unproven")}</span>;
  }
}

/** A one-page count row (P-2…P-4). */
function CountRow({
  state,
  label,
  noun,
  link,
}: Readonly<{
  state: PanelState<PageCount>;
  label: string;
  noun: MessageKey;
  link: RowLink;
}>): React.JSX.Element | null {
  if (state.status === "hidden") return null;
  const hasWork = state.status === "ready" && "count" in state.data && state.data.count > 0;
  return (
    <LedgerRow label={label} link={link} tone={toneOf(state, hasWork)}>
      {state.status === "ready" ? (
        <CountValue count={state.data} noun={noun} />
      ) : (
        <PendingValue state={state} />
      )}
    </LedgerRow>
  );
}

function StoreSnapshot({ row }: Readonly<{ row: StoreNegativeOnHandSummary }>): React.JSX.Element {
  const t = useT();
  const view = statusView(row.snapshot.status);
  const count = negativeCountLabel(row.snapshot.status, row.negativeItemCount);
  const asOf = asOfTime(row.snapshot);
  return (
    <>
      <span className="ledger__count">
        {t("overview.count.exact", {
          noun: t("overview.stock.noun"),
          count: t(count.key, count.params),
        })}
      </span>
      <span className="ledger__meta">
        {/* Healthy stays quiet (§7): a fresh snapshot shows only its as-of time. */}
        {row.snapshot.status === "fresh" ? null : (
          <span className={view.badgeClass}>{t(view.labelKey)}</span>
        )}
        {asOf ? (
          <span>{t.rich("overview.stock.asOf", { asOf: <DateTime value={asOf} /> })}</span>
        ) : null}
      </span>
    </>
  );
}

function StockRows({
  state,
}: Readonly<{ state: PanelState<StockPanel> }>): React.JSX.Element | null {
  const t = useT();
  const all: RowLink = { to: "/stock-discrepancies", text: t("overview.stock.openAll") };
  if (state.status === "hidden") return null;
  if (state.status !== "ready") {
    return (
      <LedgerRow label={t("overview.stock.labelAll")} link={all} tone={toneOf(state, false)}>
        <PendingValue state={state} />
      </LedgerRow>
    );
  }
  const { stores, truncated } = state.data;
  if (stores.length === 0) {
    return (
      <LedgerRow label={t("overview.stock.labelAll")} link={all} tone="quiet">
        <span className="ledger__quiet">{t("overview.stock.none")}</span>
      </LedgerRow>
    );
  }
  return (
    <>
      {stores.map((row) => (
        <LedgerRow
          key={row.storeId}
          label={t("overview.stock.label", { store: row.storeName })}
          link={{ to: `/stock-discrepancies/${row.storeId}`, text: t("overview.stock.open") }}
          tone={
            row.snapshot.status !== "fresh" || (row.negativeItemCount ?? 0) > 0
              ? "attention"
              : "quiet"
          }
        >
          <StoreSnapshot row={row} />
        </LedgerRow>
      ))}
      {truncated ? (
        <LedgerRow label={t("overview.stock.labelAll")} link={all} tone="quiet">
          <span className="ledger__quiet">{t("overview.stock.more")}</span>
        </LedgerRow>
      ) : null}
    </>
  );
}

export function AttentionLedger({
  session,
  nowMs,
  allHref,
}: Readonly<{ session: OverviewSession; nowMs: number; allHref?: string }>): React.JSX.Element {
  const t = useT();
  const stock = useStockPanel(session);
  const shift = useShiftPanel(session, nowMs);
  const unknown = useUnknownItemsPanel(session);
  const forceClosed = useForceClosedPanel(session, nowMs);
  const readiness = useReadinessPanel(session);
  const allHidden = [stock, shift.state, unknown, forceClosed, readiness].every(
    (s) => s.status === "hidden",
  );
  const forceClosedHref = session.activeStoreId
    ? `/shifts/force-closed?store=${session.activeStoreId}`
    : "/shifts/force-closed";
  const readinessHref = session.activeStoreId
    ? `/inventory/stores/${session.activeStoreId}/counts#counts-activation`
    : "/inventory";

  return (
    <section className="section-panel overview__attention" aria-labelledby="overview-attention">
      <div className="section-panel__head">
        <h2 id="overview-attention" className="section-panel__title">
          {t("overview.attention.title")}
        </h2>
        {allHref ? (
          <Link className="glance-head-link" to={allHref}>
            {t("overview.attention.viewAll")}
          </Link>
        ) : null}
      </div>
      {allHidden ? (
        <p className="ledger__quiet section-panel__body">
          {t("overview.attention.nothingForRole")}
        </p>
      ) : (
        <ul className="ledger">
          <StockRows state={stock} />
          <CountRow
            state={shift.state}
            label={t("overview.shift.label")}
            noun="overview.shift.noun"
            link={{ to: shift.href, text: t("overview.shift.open") }}
          />
          <CountRow
            state={unknown}
            label={t("overview.unknown.label")}
            noun="overview.unknown.noun"
            link={{ to: "/unknown-items", text: t("overview.unknown.open") }}
          />
          <CountRow
            state={forceClosed}
            label={t("overview.forceClosed.label")}
            noun="overview.forceClosed.noun"
            link={{ to: forceClosedHref, text: t("overview.forceClosed.open") }}
          />
          <CountRow
            state={readiness}
            label={t("overview.readiness.label")}
            noun="overview.readiness.noun"
            link={{ to: readinessHref, text: t("overview.readiness.open") }}
          />
        </ul>
      )}
    </section>
  );
}
