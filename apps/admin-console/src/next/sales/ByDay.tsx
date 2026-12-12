import { postingSplit } from "@/attention/glanceLogic";
import { type Locale, useLocale } from "@/i18n";
import { currenciesOf } from "@/sales-core/chartModel";
import { buildCsv } from "@/sales-core/csvExport";
import {
  DEFAULT_COMPLETED_DAYS,
  type DayRow,
  buildSummaryQuery,
  defaultRange,
  reportModel,
} from "@/sales-core/dailyLogic";
import { csvFilename, downloadCsv } from "@/sales-core/downloadCsv";
import type { SaleScope } from "@/sales-core/useSales";
import { useSalesDaily } from "@/sales-core/useSalesDaily";
import { useMemo } from "react";
import { Link } from "react-router";
import { Ic } from "../icons";
import { ScrollRegion } from "../table";
import { averageOf, percentOf } from "../today/figures";
import { fmtInt, shortDate } from "../today/format";
import { Panel } from "../today/parts";
import { Pill } from "../ui";
import type { SalesCopy } from "./copy";
import { Amt, FailurePanel, Loading } from "./parts";

/**
 * RT-1729 By day (RT-1723 section 4): the figure band and the day table for the scope, from the one
 * `consoleGetSalesSummary` read, with the existing client-side CSV. The week is the last seven
 * completed days plus today. Every figure is the server's; a day the read lacks is unknown, never 0.
 */
interface Props {
  c: SalesCopy;
  scope: SaleScope;
  sys: boolean;
  storeName: string | null;
  /** Bumped by Refresh so "today" is read again after midnight. */
  clock: number;
}

/** The scope's "today": the later of UTC and this device's day, so no store's current day is cut off. */
function useRange(clock: number) {
  // `clock` only forces a new "today" after Refresh; its value is not read.
  // biome-ignore lint/correctness/useExhaustiveDependencies: recompute on Refresh
  return useMemo(() => {
    const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return defaultRange(device ? ["UTC", device] : ["UTC"]);
  }, [clock]);
}

function PostingCell({
  c,
  row,
}: Readonly<{ c: SalesCopy; row: DayRow }>): React.JSX.Element | null {
  if (!row.kpis) return <span className="d-muted">—</span>;
  const s = postingSplit(row.kpis);
  if (s.received === 0) return <span className="d-muted">—</span>;
  const none = s.failed === 0 && s.pending === 0 && s.unknown === 0;
  return (
    <span className="d-sales-pst">
      {s.failed > 0 ? (
        <Pill kind="crit">
          <span className="d-num">{fmtInt(s.failed)}</span> {c.postFailed}
        </Pill>
      ) : null}
      {s.pending > 0 ? (
        <Pill kind="info">
          <span className="d-num">{fmtInt(s.pending)}</span> {c.postWaiting}
        </Pill>
      ) : null}
      {s.unknown > 0 ? (
        <Pill kind="unknown">
          <span className="d-num">{fmtInt(s.unknown)}</span> {c.postUnknown}
        </Pill>
      ) : null}
      {none ? <Pill kind="ok">{c.postPosted}</Pill> : null}
    </span>
  );
}

function DayState({ c, row }: Readonly<{ c: SalesCopy; row: DayRow }>): React.JSX.Element | null {
  if (row.state === "so-far") return <span className="d-tag">{c.soFar}</span>;
  if (row.state === "not-begun") return <span className="d-tag">{c.notBegun}</span>;
  return null;
}

function byCurrency(row: DayRow, code: string): string | null {
  if (!row.kpis) return null;
  return row.kpis.receivedSales.byCurrency.find((x) => x.currencyCode === code)?.total ?? "0.00";
}

type Model = ReturnType<typeof reportModel>;
type Lines = NonNullable<Model["totals"]>["receivedSales"]["byCurrency"];

function BigFigures({ lines }: Readonly<{ lines: Lines }>) {
  if (lines.length === 0) {
    return (
      <div className="d-bigfig">
        <span className="d-num">0</span>
      </div>
    );
  }
  return lines.map((l) => (
    <div key={l.currencyCode} className="d-bigfig">
      <Amt value={l.total} code={l.currencyCode} decimals={0} />
    </div>
  ));
}

function Leader({ label, children }: Readonly<{ label: string; children: React.ReactNode }>) {
  return (
    <div className="d-sales-leader">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function SystemLeaders({
  c,
  split,
}: Readonly<{ c: SalesCopy; split: ReturnType<typeof postingSplit> | null }>) {
  const postedPct =
    split && split.received > 0 ? percentOf(`${split.posted}`, `${split.received}`) : null;
  return (
    <>
      <Leader label={c.posted}>
        {postedPct === null ? "—" : <span className="d-num">{postedPct}%</span>}
      </Leader>
      <Leader label={c.postingFailed}>
        <span className={split && split.failed > 0 ? "d-crit" : undefined}>
          <span className="d-num">{split ? fmtInt(split.failed) : "—"}</span>
        </span>
      </Leader>
    </>
  );
}

function Band({ c, model, sys }: Readonly<{ c: SalesCopy; model: Model; sys: boolean }>) {
  const totals = model.totals;
  const lines = totals?.receivedSales.byCurrency ?? [];
  const receipts = totals?.receivedSales.count ?? null;
  const one = lines.length === 1 ? lines[0] : null;
  const average = one && receipts ? averageOf(one.total, receipts) : null;
  const first = model.rows[0]?.date ?? "";
  const last = model.rows.at(-1)?.date ?? "";
  return (
    <section className="d-panel d-sales-sum" aria-label={c.period}>
      <div>
        <div className="d-perf__lbl">
          {c.salesReceived} · <bdi className="d-num">{`${first} – ${last}`}</bdi>
        </div>
        <BigFigures lines={lines} />
      </div>
      <dl className="d-leaders" aria-label={c.period}>
        <Leader label={c.receipts}>
          <span className="d-num">{receipts === null ? "—" : fmtInt(receipts)}</span>
        </Leader>
        <Leader label={c.average}>
          {one && average ? <Amt value={average} code={one.currencyCode} /> : "—"}
        </Leader>
        {sys ? <SystemLeaders c={c} split={totals ? postingSplit(totals) : null} /> : null}
      </dl>
      <p className="d-caveat d-sales-cav">
        <Ic name="info" size="sm" /> {c.caveat}
        {model.partial ? ` ${c.partialDay}` : ""}
      </p>
    </section>
  );
}

function Chart({
  model,
  code,
  locale,
}: Readonly<{ model: ReturnType<typeof reportModel>; code: string; locale: Locale }>) {
  const values = model.rows.map((r) => {
    const v = byCurrency(r, code);
    return v === null ? null : Number(v);
  });
  const max = Math.max(1, ...values.map((v) => v ?? 0));
  return (
    <div className="d-sales-chart" aria-hidden="true">
      {model.rows.map((r, i) => (
        <div key={r.date}>
          <i
            className={r.state === "so-far" ? "now" : undefined}
            style={{ blockSize: `${Math.round(((values[i] ?? 0) / max) * 100)}%` }}
          />
          <span className="d-tnum">{shortDate(r.date, locale).split(" ").slice(-2).join(" ")}</span>
        </div>
      ))}
    </div>
  );
}

function SalesCell({ c, row }: Readonly<{ c: SalesCopy; row: DayRow }>) {
  const lines = row.kpis?.receivedSales.byCurrency ?? [];
  if (!row.kpis) return <span className="d-muted">{c.unknownDay}</span>;
  if (lines.length === 0) return <span className="d-num">0</span>;
  return lines.map((l) => (
    <div key={l.currencyCode}>
      <Amt value={l.total} code={l.currencyCode} />
    </div>
  ));
}

function AverageCell({ row }: Readonly<{ row: DayRow }>) {
  const count = row.kpis?.receivedSales.count ?? null;
  const lines = row.kpis?.receivedSales.byCurrency ?? [];
  if (lines.length !== 1 || !count) return "—";
  return <Amt value={averageOf(lines[0].total, count) ?? "0.00"} code={lines[0].currencyCode} />;
}

function DayTableRow({
  c,
  row,
  sys,
  locale,
}: Readonly<{ c: SalesCopy; row: DayRow; sys: boolean; locale: Locale }>) {
  const count = row.kpis?.receivedSales.count ?? null;
  return (
    <tr>
      <td>
        <span className="d-tnum">{shortDate(row.date, locale)}</span> <DayState c={c} row={row} />
      </td>
      <td className="r em">
        <SalesCell c={c} row={row} />
      </td>
      <td className="r">
        <span className="d-num">{count === null ? "—" : fmtInt(count)}</span>
      </td>
      <td className="r">
        <AverageCell row={row} />
      </td>
      {sys ? (
        <td>
          <PostingCell c={c} row={row} />
        </td>
      ) : null}
    </tr>
  );
}

export function ByDay({ c, scope, sys, storeName, clock }: Readonly<Props>): React.JSX.Element {
  const locale = useLocale();
  const range = useRange(clock);
  const read = useSalesDaily(scope, buildSummaryQuery(range, scope.activeStoreId));
  if (read.isLoading) return <Loading c={c} height={220} />;
  if (read.error) {
    return <FailurePanel c={c} failure={read.error} retry={read.retry} label={c.tDay} />;
  }
  if (!read.summary) return <Loading c={c} height={220} />;
  const model = reportModel(read.summary);
  const codes = currenciesOf(model);
  const empty = (model.totals?.receivedSales.count ?? 0) === 0;
  const exportCsv = () =>
    downloadCsv(
      csvFilename(model.rows[0]?.date ?? "", model.rows.at(-1)?.date ?? ""),
      buildCsv(model, { locale, storeName, includeSystemDetail: sys }),
    );
  return (
    <div className="d-stack">
      <Band c={c} model={model} sys={sys} />
      {empty ? (
        <section className="d-panel">
          <div className="d-empty">
            <h3>{c.noSalesTitle}</h3>
            <p>{c.noSalesBody(DEFAULT_COMPLETED_DAYS)}</p>
          </div>
        </section>
      ) : (
        <Panel
          id="d-sales-days-h"
          title={c.tDay}
          aside={
            <>
              <Link className="d-btn d-btn--sm d-btn--text" to="/next/insights/daily">
                {c.fullReport}
                <Ic name="arrow" size="sm" flip />
              </Link>
              <button type="button" className="d-btn d-btn--sm" onClick={exportCsv}>
                <Ic name="download" size="sm" />
                {c.export}
              </button>
            </>
          }
        >
          {codes[0] ? <Chart model={model} code={codes[0]} locale={locale} /> : null}
          <ScrollRegion caption={c.tDay} className="d-sales-tablewrap">
            <table className="d-table">
              <caption className="d-sr">{c.tDay}</caption>
              <thead>
                <tr>
                  <th>{c.date}</th>
                  <th className="r">{c.salesReceived}</th>
                  <th className="r">{c.receipts}</th>
                  <th className="r">{c.average}</th>
                  {sys ? <th>{c.posting}</th> : null}
                </tr>
              </thead>
              <tbody>
                {model.rows
                  .slice()
                  .reverse()
                  .map((r) => (
                    <DayTableRow key={r.date} c={c} row={r} sys={sys} locale={locale} />
                  ))}
              </tbody>
            </table>
          </ScrollRegion>
          <div className="d-tfoot">
            <span className="d-muted">{c.exportNote}</span>
          </div>
        </Panel>
      )}
    </div>
  );
}
