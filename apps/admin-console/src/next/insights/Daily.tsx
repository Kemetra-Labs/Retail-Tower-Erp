import { type Locale, type MessageKey, useT } from "@/i18n";
import { dayRowId } from "@/lib/dayRowId";
import { type MetricId, metricDefinition } from "@/lib/metricRegistry";
import type { SalesSummaryErrorRender } from "@/lib/sales-summary-queries";
import { buildCsv } from "@/sales-core/csvExport";
import {
  type DailyRange,
  type DayRow,
  type ReportModel,
  buildSummaryQuery,
  rangeFromSearch,
  rangeToSearch,
  reportModel,
  validateRange,
} from "@/sales-core/dailyLogic";
import { csvFilename, downloadCsv } from "@/sales-core/downloadCsv";
import type { SaleScope } from "@/sales-core/useSales";
import { useSalesDaily } from "@/sales-core/useSalesDaily";
import { useId, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Ic } from "../icons";
import { ScrollRegion } from "../table";
import { dateTimeYearLabel, shortDate } from "../today/format";
import { LoadingPanel } from "../workspace";
import { DailyChart } from "./DailyChart";
import { RangeFilter, presetRange } from "./RangeFilter";
import type { InsightsCopy } from "./copy";
import { DayLabel, MONEY, MetricCell, StatusCell, statusMetrics } from "./dayCells";

/**
 * RT-1781 Insights › Sales by day (RT-1748 plan, I1): the full daily received-sales report on the one
 * `consoleGetSalesSummary` read the classic `/sales-daily` makes (same query, same cache key). The
 * URL is the state (`from`, `to`); an invalid period sends nothing. Two exact tables, the bar chart
 * under the first, a day panel and the existing client-side CSV. Every figure is the server's; the
 * footer is `rangeTotals`; a day the read lacks is Unknown, never 0.
 */
const RANGE_KEY: Readonly<Record<string, MessageKey>> = {
  "to-before-from": "sales.filter.rangeReversed",
  "range-too-wide": "sales.filter.spanTooWide",
};

/** A 400 belongs at the To field; every other failure is the body's. */
function fieldError(error: SalesSummaryErrorRender | undefined): MessageKey | undefined {
  if (error?.kind === "range") return RANGE_KEY[error.problem];
  return error?.kind === "field" ? "salesDaily.range.rejected" : undefined;
}

function Failure({
  c,
  error,
  retry,
}: Readonly<{ c: InsightsCopy; error: SalesSummaryErrorRender; retry: () => void }>) {
  const t = useT();
  if (error.kind === "range" || error.kind === "field") return null;
  if (error.kind === "not-found") {
    return (
      <section className="d-panel">
        <div className="d-empty">
          <p>{c.viewNoAccess}</p>
        </div>
      </section>
    );
  }
  const limited = error.kind === "rate-limited";
  const retryable = limited || error.kind === "server";
  const requestId = limited ? undefined : error.requestId;
  return (
    <section className="d-panel d-ins-fail" role="alert">
      <p>
        <Ic name="alert" size="sm" /> {limited ? c.rateLimitedBody : c.failed}
        {/* A final error says why no retry helps; a retryable one has its button. */}
        {error.kind === "generic" ? ` ${t(error.messageKey)}` : null}
      </p>
      {requestId ? (
        <p className="d-muted">
          {c.requestId}: <bdi className="d-mono">{requestId}</bdi>
        </p>
      ) : null}
      {retryable ? (
        <button type="button" className="d-btn d-btn--sm" onClick={retry}>
          {c.retry}
        </button>
      ) : null}
    </section>
  );
}

function Context({
  model,
  storeName,
  locale,
}: Readonly<{ model: ReportModel; storeName: string | null; locale: Locale }>) {
  const t = useT();
  const from = model.rows[0]?.date ?? "";
  const to = model.rows.at(-1)?.date ?? "";
  const scope =
    model.scope === "all_in_scope"
      ? t("metrics.context.allInScope", { count: model.storeCount })
      : t.rich("metrics.context.store", { store: <bdi>{storeName ?? model.storeRef ?? ""}</bdi> });
  const zones = model.zones.join(locale === "ar" ? "، " : ", ");
  return (
    <p className="d-muted d-ins-context">
      {scope} ·{" "}
      {t.rich("metrics.context.range", {
        from: <bdi className="d-num">{shortDate(from, locale)}</bdi>,
        to: <bdi className="d-num">{shortDate(to, locale)}</bdi>,
      })}
      {zones ? (
        <>
          {" · "}
          {t.rich(model.zones.length === 1 ? "metrics.context.zone" : "metrics.context.zones", {
            zone: <bdi dir="ltr">{zones}</bdi>,
            zones: <bdi dir="ltr">{zones}</bdi>,
          })}
        </>
      ) : null}
      {" · "}
      {t.rich("metrics.context.asOf", {
        asOf: <bdi className="d-num">{dateTimeYearLabel(model.asOf, locale)}</bdi>,
      })}
      {model.partial ? ` · ${t("salesDaily.context.soFar")}` : null}
    </p>
  );
}

interface TableProps {
  title: string;
  model: ReportModel;
  metrics: readonly MetricId[];
  cell: (row: DayRow["kpis"], metric: MetricId) => React.ReactNode;
  rowIds?: boolean;
  locale: Locale;
}

function DayTable({ title, model, metrics, cell, rowIds, locale }: Readonly<TableProps>) {
  const t = useT();
  return (
    <ScrollRegion caption={title}>
      <table className="d-table d-ins-table">
        <caption className="d-sr">{title}</caption>
        <thead>
          <tr>
            <th scope="col">{t("salesDaily.col.day")}</th>
            {metrics.map((m) => (
              <th key={m} scope="col" className="r">
                {t(metricDefinition(m).labelKey)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {model.rows.map((row) => (
            <tr key={row.date} id={rowIds ? dayRowId(row.date) : undefined} data-date={row.date}>
              <th scope="row">
                <DayLabel date={row.date} state={row.state} locale={locale} />
              </th>
              {metrics.map((m) => (
                <td key={m} className="r">
                  {cell(row.kpis, m)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">
              {t(model.partial ? "salesDaily.row.totalSoFar" : "salesDaily.row.total")}
            </th>
            {metrics.map((m) => (
              <td key={m} className="r">
                {cell(model.totals, m)}
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
    </ScrollRegion>
  );
}

/** The row picked, else the latest day that has begun, else the last day (the classic rule). */
function pickedRow(model: ReportModel, chosen: string | null): DayRow | undefined {
  return (
    model.rows.find((r) => r.date === chosen) ??
    [...model.rows].reverse().find((r) => r.state !== "not-begun") ??
    model.rows.at(-1)
  );
}

function DayPanel({
  c,
  model,
  storeId,
  sys,
  locale,
}: Readonly<{
  c: InsightsCopy;
  model: ReportModel;
  storeId: string | null;
  sys: boolean;
  locale: Locale;
}>) {
  const t = useT();
  const id = useId();
  const [chosen, setChosen] = useState<string | null>(null);
  const row = pickedRow(model, chosen);
  if (!row) return null;
  const receipts = new URLSearchParams({ date: row.date, ...(storeId ? { store: storeId } : {}) });
  return (
    <section className="d-panel d-ins-day" aria-labelledby={`${id}-h`}>
      <div className="d-panel__h">
        <h2 id={`${id}-h`}>{c.dayTitle}</h2>
      </div>
      <div className="d-ins-daybody">
        <label className="d-field" htmlFor={`${id}-pick`}>
          <span className="lbl">{c.dayPick}</span>
          <span className="d-input">
            <select id={`${id}-pick`} value={row.date} onChange={(e) => setChosen(e.target.value)}>
              {model.rows.map((r) => (
                <option key={r.date} value={r.date}>
                  {shortDate(r.date, locale)}
                </option>
              ))}
            </select>
          </span>
        </label>
        <div aria-live="polite">
          <p>
            <DayLabel date={row.date} state={row.state} locale={locale} />
          </p>
          <dl className="d-ins-dl">
            {[...MONEY, ...statusMetrics(sys)].map((m) => (
              <div key={m}>
                <dt>{t(metricDefinition(m).labelKey)}</dt>
                <dd>
                  <MetricCell kpis={row.kpis} metric={m} />
                </dd>
              </div>
            ))}
          </dl>
        </div>
        {storeId ? (
          <Link className="d-btn d-btn--text" to={`/next/sales/receipts?${receipts.toString()}`}>
            {c.receiptsLink}
            <Ic name="arrow" size="sm" flip />
          </Link>
        ) : null}
      </div>
    </section>
  );
}

function Report({
  c,
  model,
  storeName,
  sys,
  locale,
}: Readonly<{
  c: InsightsCopy;
  model: ReportModel;
  storeName: string | null;
  sys: boolean;
  locale: Locale;
}>) {
  const status = statusMetrics(sys);
  const storeId = model.scope === "store" ? model.storeRef : null;
  const exportCsv = () =>
    downloadCsv(
      csvFilename(model.rows[0]?.date ?? "", model.rows.at(-1)?.date ?? ""),
      buildCsv(model, {
        locale,
        storeName: model.scope === "store" ? storeName : null,
        includeSystemDetail: sys,
      }),
    );
  return (
    <>
      <Context model={model} storeName={storeName} locale={locale} />
      <section className="d-panel" aria-labelledby="d-ins-money-h">
        <div className="d-panel__h">
          <h2 id="d-ins-money-h">{c.moneyTitle}</h2>
          <span className="m">
            <button type="button" className="d-btn d-btn--sm" onClick={exportCsv}>
              <Ic name="download" size="sm" />
              {c.export}
            </button>
          </span>
        </div>
        <DayTable
          title={c.moneyTitle}
          model={model}
          metrics={MONEY}
          cell={(kpis, m) => <MetricCell kpis={kpis} metric={m} />}
          rowIds
          locale={locale}
        />
        <div className="d-tfoot">
          <span className="d-muted">{c.exportNote}</span>
        </div>
        <DailyChart c={c} model={model} locale={locale} />
      </section>
      <div className="d-ins-split">
        <section className="d-panel" aria-labelledby="d-ins-status-h">
          <div className="d-panel__h">
            <h2 id="d-ins-status-h">{sys ? c.statusTitle : c.shiftsTitle}</h2>
          </div>
          <DayTable
            title={sys ? c.statusTitle : c.shiftsTitle}
            model={model}
            metrics={status}
            cell={(kpis, m) => <StatusCell kpis={kpis} metric={m} />}
            locale={locale}
          />
        </section>
        <DayPanel c={c} model={model} storeId={storeId} sys={sys} locale={locale} />
      </div>
    </>
  );
}

/** The applied period: the URL's, else the last 7 days to the scope's suggested today. */
function appliedRange(search: URLSearchParams, today: string): DailyRange {
  return rangeFromSearch(search) ?? presetRange("last7", today);
}

export function InsightsDaily({
  c,
  scope,
  sys,
  storeName,
  today,
  locale,
}: Readonly<{
  c: InsightsCopy;
  scope: SaleScope;
  sys: boolean;
  storeName: string | null;
  today: string;
  locale: Locale;
}>): React.JSX.Element {
  const [search, setSearch] = useSearchParams();
  const range = appliedRange(search, today);
  const invalid = Object.keys(validateRange(range)).length > 0;
  const read = useSalesDaily(scope, invalid ? null : buildSummaryQuery(range, scope.activeStoreId));
  const body = () => {
    if (invalid) return null;
    if (read.isLoading || (!read.summary && !read.error)) {
      return <LoadingPanel label={c.loadingLabel} height={260} />;
    }
    if (read.error) return <Failure c={c} error={read.error} retry={read.retry} />;
    if (!read.summary) return null;
    return (
      // A new scope starts a new report: the picked day and chart currency do not carry over.
      <Report
        key={`${scope.tenantId ?? ""}:${scope.activeStoreId ?? ""}`}
        c={c}
        model={reportModel(read.summary)}
        storeName={storeName}
        sys={sys}
        locale={locale}
      />
    );
  };
  return (
    <div className="d-stack">
      <RangeFilter
        c={c}
        range={range}
        today={today}
        serverError={fieldError(read.error)}
        onApply={(next) => setSearch(rangeToSearch(next))}
      />
      {body()}
    </div>
  );
}
