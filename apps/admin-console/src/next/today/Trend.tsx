import type { Locale } from "@/i18n";
import type { TodayCopy } from "./copy";
import type { TodayFigures, TrendPoint } from "./figures";
import { dayOfMonth, fmtAmount, shortDate, weekdayName } from "./format";
import { Panel } from "./parts";

/**
 * RT-1721 the 14-day trend: 13 completed business days plus today so far, drawn open. The same
 * weekday as today (last week's) is marked. Bars are sized from the read's exact totals; the
 * "Show as a table" alternative carries every figure for people who cannot read the bars.
 */
type Ready = TodayFigures & { state: "ready" };

function height(p: TrendPoint, max: number): string {
  const v = p.total === null ? 0 : Number(p.total);
  return `${max > 0 ? Math.max(1, (v / max) * 100) : 0}%`;
}

export function Trend({
  c,
  locale,
  figures,
}: Readonly<{ c: TodayCopy; locale: Locale; figures: Ready }>): React.JSX.Element {
  const { points, currency } = figures.trend;
  const max = Math.max(...points.map((p) => (p.total === null ? 0 : Number(p.total))), 0);
  const weekday = weekdayName(figures.date, locale);
  const cls = (p: TrendPoint): string => (p.today ? "now" : p.sameWeekday ? "same" : "");
  return (
    <Panel
      id="d-today-trend"
      title={c.trend}
      aside={currency ? c.trendIn(c.currency(currency)) : null}
    >
      <div className="d-today-trend" role="img" aria-label={c.trend}>
        {points.map((p) => (
          <i
            key={p.date}
            className={`${cls(p)}${p.total === null ? " none" : ""}`.trim()}
            style={{ blockSize: p.total === null ? "6px" : height(p, max) }}
          />
        ))}
      </div>
      <div className="d-today-trend__x" aria-hidden="true">
        {points.map((p) => (
          <span key={p.date} className={cls(p)}>
            {dayOfMonth(p.date)}
          </span>
        ))}
      </div>
      <div className="d-today-legend">
        <span>
          <i className="same" />
          {c.trendSame(weekday)}
        </span>
        <span>
          <i />
          {c.trendOther}
        </span>
        <span>
          <i className="now" />
          {c.trendNow}
        </span>
      </div>
      <details className="d-today-alt">
        <summary>{c.asTable}</summary>
        <table className="d-table">
          <thead>
            <tr>
              <th scope="col">{c.day}</th>
              <th scope="col" className="r">
                {c.salesCol(currency ? c.currency(currency) : "")}
              </th>
            </tr>
          </thead>
          <tbody>
            {[...points].reverse().map((p) => (
              <tr key={p.date}>
                <td>
                  {shortDate(p.date, locale)}
                  {p.today ? ` · ${c.trendNow}` : ""}
                </td>
                <td className="r">
                  <span className="d-num m">
                    {p.total === null ? c.noFigure : fmtAmount(p.total)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </Panel>
  );
}
