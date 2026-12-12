import type { OpenShiftsToday } from "@/attention/todayPanels";
import type { PanelState } from "@/attention/usePanelQuery";
import type { Locale } from "@/i18n";
import { useState } from "react";
import type { TodayCopy } from "./copy";
import type { CurrencyLine, TodayFigures } from "./figures";
import { averageOf } from "./figures";
import { fmtAmount, fmtInt, weekdayName } from "./format";
import { Money, PanelSkeleton, ReadError } from "./parts";
import type { TillStats } from "./tills";

/**
 * RT-1721 Pulse: the day in one band. Sales received so far today (per currency), its share of the
 * same weekday's FULL day, and the leaders: receipts, tills, average receipt, open shifts, posted.
 * A figure the read or the role cannot give is absent or a dash, never zero.
 */
interface PulseProps {
  c: TodayCopy;
  locale: Locale;
  figures: TodayFigures | null;
  summary: PanelState<unknown>;
  tills: TillStats | null;
  openShifts: PanelState<OpenShiftsToday>;
  /** Share of today's received sales posted to the books; null when not shown for the role. */
  postedPct: number | null;
  /** Open-shift count narrowed to the scope; null when the figure is omitted. */
  openCount: number | null;
  /** The count is a lower bound (a truncated summary). */
  openMore?: boolean;
}

function RefLine({
  c,
  locale,
  line,
  date,
}: Readonly<{
  c: TodayCopy;
  locale: Locale;
  line: CurrencyLine;
  date: string;
}>): React.JSX.Element {
  const weekday = weekdayName(date, locale);
  if (line.percent === null || line.reference === null) {
    return <div className="d-today-ref">{c.ofLastNoRef(weekday)}</div>;
  }
  return (
    <div className="d-today-ref">
      {c.ofLast(weekday, line.percent, `${fmtAmount(line.reference)} ${c.currency(line.code)}`)}
      <span className="d-today-prog" aria-hidden="true">
        <i style={{ inlineSize: `${Math.min(100, line.percent)}%` }} />
      </span>
    </div>
  );
}

export function Lead({
  c,
  locale,
  figures,
}: Readonly<{ c: TodayCopy; locale: Locale; figures: TodayFigures }>): React.JSX.Element {
  // RT-1810: a day the read covers with no sale is a known zero, never "—" (Sales says 0 too).
  if (figures.state === "ready" && figures.lines.length === 0 && figures.receipts === 0) {
    return (
      <div>
        <div className="d-perf__lbl">{c.salesSoFar}</div>
        <div className="d-bigfig">
          <span className="d-num">{fmtInt(0)}</span>
        </div>
        <div className="d-today-ref">{c.noSalesYet}</div>
      </div>
    );
  }
  if (figures.state !== "ready" || figures.lines.length === 0) {
    return (
      <div>
        <div className="d-perf__lbl">{c.salesSoFar}</div>
        <div className="d-bigfig">
          <span className="d-num">{c.noFigure}</span>
        </div>
        {figures.state === "mixed" ? <div className="d-today-ref">{c.mixedDays}</div> : null}
      </div>
    );
  }
  return (
    <div>
      <div className="d-perf__lbl">{c.salesSoFar}</div>
      {figures.lines.map((line) => (
        <div key={line.code}>
          <div className="d-bigfig">
            <Money value={line.total} code={line.code} c={c} />
          </div>
          <RefLine c={c} locale={locale} line={line} date={figures.referenceDate} />
        </div>
      ))}
    </div>
  );
}

function Leader({
  label,
  value,
  note,
  more,
}: Readonly<{
  label: string;
  value: React.ReactNode;
  note?: string;
  more?: boolean;
}>): React.JSX.Element {
  return (
    <div className={more ? "d-today-more" : undefined}>
      <dt>{label}</dt>
      <dd>
        {value}
        {note ? <small className="bad">{note}</small> : null}
      </dd>
    </div>
  );
}

function averageIn(ready: (TodayFigures & { state: "ready" }) | null): {
  oneCurrency: CurrencyLine | null;
  average: string | null;
} {
  const oneCurrency = ready && ready.lines.length === 1 ? (ready.lines[0] ?? null) : null;
  const average =
    oneCurrency && ready?.receipts ? averageOf(oneCurrency.total, ready.receipts) : null;
  return { oneCurrency, average };
}

function Leaders({
  c,
  figures,
  tills,
  postedPct,
  openCount,
  openMore,
  expanded,
}: Readonly<
  Pick<PulseProps, "c" | "figures" | "tills" | "postedPct" | "openCount" | "openMore"> & {
    expanded: boolean;
  }
>): React.JSX.Element {
  const ready = figures?.state === "ready" ? figures : null;
  const { oneCurrency, average } = averageIn(ready);
  return (
    <dl className="d-leaders" data-more={expanded ? "" : undefined} aria-label={c.figuresLabel}>
      <Leader
        label={c.receipts}
        value={
          <span className="d-num">
            {ready?.receipts == null ? c.noFigure : fmtInt(ready.receipts)}
          </span>
        }
      />
      {tills ? (
        <Leader
          label={c.tillsOnline}
          value={
            <span className="d-num">
              {tills.online}/{tills.total}
              {tills.more ? "+" : ""}
            </span>
          }
          note={tills.silent > 0 ? c.notSending(tills.silent) : undefined}
        />
      ) : null}
      {average && oneCurrency ? (
        <Leader
          label={c.average}
          more
          value={<Money value={average} code={oneCurrency.code} c={c} />}
        />
      ) : null}
      {openCount !== null ? (
        <Leader
          label={c.openShifts}
          more
          value={
            <span className="d-num">
              {fmtInt(openCount)}
              {openMore ? "+" : ""}
            </span>
          }
        />
      ) : null}
      {postedPct !== null ? (
        <Leader label={c.posted} more value={<span className="d-num">{postedPct}%</span>} />
      ) : null}
    </dl>
  );
}

export function Pulse(props: Readonly<PulseProps>): React.JSX.Element | null {
  const { c, locale, figures, summary } = props;
  const [expanded, setExpanded] = useState(false);
  if (summary.status === "hidden") return null;
  if (summary.status === "loading" || (summary.status === "ready" && !figures)) {
    return (
      <section className="d-panel d-today-pulse" aria-label={c.pulseLabel} aria-busy="true">
        <PanelSkeleton height={96} label={c.loadingRows} />
      </section>
    );
  }
  if (summary.status === "error") {
    return (
      <section className="d-panel d-today-pulse" aria-label={c.pulseLabel}>
        <ReadError c={c} requestId={summary.requestId} retry={summary.retry} />
      </section>
    );
  }
  return (
    <section className="d-panel d-today-pulse" aria-label={c.pulseLabel}>
      {figures ? <Lead c={c} locale={locale} figures={figures} /> : null}
      <div>
        <Leaders {...props} expanded={expanded} />
        <button
          type="button"
          className="d-today-morebtn"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? c.fewerFigures : c.moreFigures}
        </button>
      </div>
    </section>
  );
}
