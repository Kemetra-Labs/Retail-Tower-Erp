import { type Locale, type MessageKey, useT } from "@/i18n";
import { reportModel } from "@/sales-core/dailyLogic";
import {
  type PostingHealthModel,
  type PostingVerdict,
  postingHealthModel,
} from "@/sales-core/postingHealthLogic";
import type { SaleScope } from "@/sales-core/useSales";
import { useId } from "react";
import { Link } from "react-router";
import { ScrollRegion } from "../table";
import { fmtInt } from "../today/format";
import { Context } from "./Daily";
import { SummaryReport } from "./SummaryReport";
import type { InsightsCopy } from "./copy";
import { Count, DayLabel } from "./dayCells";

/**
 * RT-1783 Insights › Posting by day (RT-1748 plan, I3, D2): the classic `/posting-health` report on
 * the same `consoleGetSalesSummary` read under its own `posting-health` key, with the period filter
 * of I1 (D4: `from`, `to` in the URL). Each day's served posting counts and its verdict in words
 * (`sales-core/postingHealthLogic`); `unknown` is its own count and never joins another verdict; a
 * day missing from the read is Unknown, never 0; the footer is the server's `rangeTotals`.
 */
const VERDICT_KEY: Readonly<Record<PostingVerdict, MessageKey>> = {
  fullyPosted: "postingHealth.verdict.fullyPosted",
  needsAttention: "postingHealth.verdict.needsAttention",
  unknownRows: "postingHealth.verdict.unknownRows",
  beforeBooksStart: "postingHealth.verdict.beforeBooksStart",
  noSales: "postingHealth.verdict.noSales",
  noData: "postingHealth.verdict.noData",
  running: "postingHealth.verdict.running",
  notBegun: "postingHealth.verdict.notBegun",
};

/** A verdict that asks for a look is tinted (a pill); the words carry the verdict. */
const VERDICT_TONE: Readonly<Partial<Record<PostingVerdict, string>>> = {
  needsAttention: "crit",
  unknownRows: "warn",
  noData: "warn",
};

const COUNTS = ["posted", "pending", "failed", "unknown"] as const;
type CountKeyName = (typeof COUNTS)[number] | "beforeBooksStart";
const COL_KEY: Readonly<Record<CountKeyName, MessageKey>> = {
  posted: "postingHealth.col.posted",
  pending: "postingHealth.col.pending",
  failed: "postingHealth.col.failed",
  unknown: "postingHealth.col.unknown",
  beforeBooksStart: "postingHealth.col.beforeBooksStart",
};

/** History has a column only where the range holds any (RTV-92): most businesses never have it. */
function columnsOf(model: PostingHealthModel): readonly CountKeyName[] {
  const history = model.rows.some((row) => (row.beforeBooksStart ?? 0) > 0);
  return history ? [...COUNTS, "beforeBooksStart"] : COUNTS;
}

/** One row of the posting table: its header cell, the served counts, and the verdict cell. */
function CountsRow({
  columns,
  head,
  cell,
  tail,
  date,
  scope = "row",
}: Readonly<{
  columns: readonly CountKeyName[];
  head: React.ReactNode;
  cell: (key: CountKeyName) => React.ReactNode;
  tail: React.ReactNode;
  date?: string;
  scope?: "row" | "col";
}>) {
  const Cell = scope === "col" ? "th" : "td";
  return (
    <tr data-date={date}>
      <th scope={scope}>{head}</th>
      {columns.map((k) => (
        <Cell key={k} className="r" scope={scope === "col" ? "col" : undefined}>
          {cell(k)}
        </Cell>
      ))}
      {scope === "col" ? <th scope="col">{tail}</th> : <td>{tail}</td>}
    </tr>
  );
}

function Verdict({ verdict }: Readonly<{ verdict: PostingVerdict }>): React.JSX.Element {
  const t = useT();
  const tone = VERDICT_TONE[verdict];
  return (
    <span className={tone ? `d-pill d-pill--${tone}` : "d-tag"}>{t(VERDICT_KEY[verdict])}</span>
  );
}

function Summary({ model }: Readonly<{ model: PostingHealthModel }>) {
  const t = useT();
  return (
    <div className="d-ins-context">
      {model.zonesComplete ? null : (
        <p className="d-muted">
          {t("postingHealth.context.zonesPartial", { count: model.readStores })}
        </p>
      )}
      <p>
        {t("postingHealth.summary.days", {
          fully: fmtInt(model.fullyPostedDays),
          total: fmtInt(model.completedDays),
        })}
        {model.daysWithFailures > 0
          ? ` ${t("postingHealth.summary.failures", { days: fmtInt(model.daysWithFailures) })}`
          : null}
      </p>
    </div>
  );
}

function PostingTable({
  model,
  locale,
  repair,
}: Readonly<{ model: PostingHealthModel; locale: Locale; repair: boolean }>) {
  const t = useT();
  const title = t("postingHealth.table.caption");
  const hintId = useId();
  const columns = columnsOf(model);
  return (
    <section className="d-panel" aria-labelledby="d-ins-posting-h">
      <div className="d-panel__h">
        <h2 id="d-ins-posting-h">{title}</h2>
      </div>
      <p id={hintId} className="d-muted d-ins-hint">
        {t("postingHealth.table.hint")}
      </p>
      <ScrollRegion caption={title}>
        <table className="d-table d-ins-table" aria-describedby={hintId}>
          <caption className="d-sr">{title}</caption>
          <thead>
            <CountsRow
              columns={columns}
              head={t("postingHealth.col.day")}
              cell={(k) => t(COL_KEY[k])}
              tail={t("postingHealth.col.verdict")}
              scope="col"
            />
          </thead>
          <tbody>
            {model.rows.map((row) => (
              <CountsRow
                key={row.date}
                columns={columns}
                date={row.date}
                head={<DayLabel date={row.date} state={row.state} locale={locale} />}
                cell={(k) => <Count value={row[k]} />}
                tail={<Verdict verdict={row.verdict} />}
              />
            ))}
          </tbody>
          <tfoot>
            <CountsRow
              columns={columns}
              head={t(model.partial ? "postingHealth.row.totalSoFar" : "postingHealth.row.total")}
              cell={(k) => <Count value={model.totals?.[k] ?? null} />}
              tail="—"
            />
          </tfoot>
        </table>
      </ScrollRegion>
      {repair ? (
        <div className="d-tfoot d-ins-repair">
          <span className="d-muted">
            {t("postingHealth.repairHint")}{" "}
            <Link to="/next/books/repair">{t("reports.item.salesRepair.title")}</Link>
          </span>
        </div>
      ) : null}
    </section>
  );
}

export function InsightsPosting({
  c,
  scope,
  today,
  locale,
  repair,
  storeName,
}: Readonly<{
  c: InsightsCopy;
  scope: SaleScope;
  today: string;
  locale: Locale;
  storeName: string | null;
  /** The member may open the repair queue (VNext Books › Repair; gated as `/sales-needing-repair`). */
  repair: boolean;
}>): React.JSX.Element {
  return (
    <SummaryReport c={c} report="posting-health" scope={scope} today={today}>
      {(summary) => {
        // One base model per render, shared by the context line and the verdicts.
        const base = reportModel(summary);
        const model = postingHealthModel(base);
        return (
          <>
            <Context model={base} storeName={storeName} locale={locale} />
            <Summary model={model} />
            <PostingTable model={model} locale={locale} repair={repair} />
          </>
        );
      }}
    </SummaryReport>
  );
}
