import { DIRECTION, type Locale, useT } from "@/i18n";
import { BAR_WIDTH, chartModel, currenciesOf } from "@/sales-core/chartModel";
import type { ReportModel } from "@/sales-core/dailyLogic";
import { useId, useState } from "react";
import { ScrollRegion } from "../table";
import { fmtInt } from "../today/format";
import type { InsightsCopy } from "./copy";

/**
 * RT-1781 the By day bars (RT-1748 plan 3.7, D7): a summary of the money table above it, never a
 * replacement. Geometry is `sales-core/chartModel` (server figures size the bars; one currency at a
 * time; an unknown day draws no bar; a running day is hatched and named in words; the time axis
 * mirrors by position in RTL). The drawing is hidden from assistive tech because every figure is in
 * the table, which comes first in reading and tab order (AC e). Its one control, the currency, comes
 * after the table. No motion, no inline style.
 */
function CurrencyPick({
  c,
  codes,
  value,
  onChange,
}: Readonly<{
  c: InsightsCopy;
  codes: readonly string[];
  value: string;
  onChange: (code: string) => void;
}>): React.JSX.Element | null {
  const id = useId();
  if (codes.length < 2) return null;
  return (
    <div className="d-ins-cur">
      <label htmlFor={id}>{c.chartCurrency}</label>
      <span className="d-input">
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
          {codes.map((code) => (
            <option key={code} value={code}>
              {code}
            </option>
          ))}
        </select>
      </span>
    </div>
  );
}

/** A bar's date: day and month only, so it fits under its bar ("4 Dec" / «4 ديسمبر»). */
function barDate(date: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === "ar" ? "ar-EG-u-nu-latn" : "en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${date}T12:00:00Z`));
}

function Bars({
  model,
  currency,
  locale,
}: Readonly<{ model: ReportModel; currency: string; locale: Locale }>): React.JSX.Element {
  const t = useT();
  const g = chartModel(model, currency, DIRECTION[locale]);
  const hatch = `d-ins-hatch-${useId().replaceAll(":", "")}`;
  const rtl = DIRECTION[locale] === "rtl";
  return (
    <svg
      className="d-ins-svg"
      aria-hidden="true"
      focusable="false"
      viewBox={`0 0 ${g.width} ${g.height}`}
      width={g.width}
      height={g.height}
    >
      <defs>
        <pattern
          id={hatch}
          patternUnits="userSpaceOnUse"
          width="6"
          height="6"
          patternTransform="rotate(45)"
        >
          <rect className="d-ins-hatch-bg" width="6" height="6" />
          <line className="d-ins-hatch-ln" x1="0" y1="0" x2="0" y2="6" strokeWidth="3" />
        </pattern>
      </defs>
      {g.ticks.map((tick) => (
        <g key={tick.value}>
          <line
            className="d-ins-grid"
            x1={g.axisX}
            x2={rtl ? 12 : g.width - 12}
            y1={tick.y}
            y2={tick.y}
          />
          <text
            className="d-ins-tick"
            x={rtl ? g.axisX + 8 : g.axisX - 8}
            y={tick.y + 4}
            textAnchor={rtl ? "start" : "end"}
          >
            {fmtInt(tick.value)}
          </text>
        </g>
      ))}
      {g.bars.map((bar) => (
        <g key={bar.date}>
          {bar.kind === "value" ? (
            <>
              <rect
                className={bar.state === "so-far" ? "d-ins-bar d-ins-bar--now" : "d-ins-bar"}
                x={bar.x}
                y={bar.y}
                width={BAR_WIDTH}
                height={bar.height}
                fill={bar.state === "so-far" ? `url(#${hatch})` : undefined}
              />
              <text className="d-ins-val" x={bar.cx} y={bar.y - 6} textAnchor="middle">
                {bar.label}
              </text>
            </>
          ) : (
            <text className="d-ins-miss" x={bar.cx} y={g.baselineY - 8} textAnchor="middle">
              {t(bar.kind === "unknown" ? "salesDaily.chart.unknown" : "salesDaily.chart.notBegun")}
            </text>
          )}
          <text className="d-ins-day" x={bar.cx} y={g.baselineY + 18} textAnchor="middle">
            {barDate(bar.date, locale)}
          </text>
          {bar.kind === "value" && bar.state === "so-far" ? (
            <text className="d-ins-miss" x={bar.cx} y={g.baselineY + 34} textAnchor="middle">
              {t("salesDaily.chart.soFar")}
            </text>
          ) : null}
        </g>
      ))}
    </svg>
  );
}

export function DailyChart({
  c,
  model,
  locale,
}: Readonly<{ c: InsightsCopy; model: ReportModel; locale: Locale }>): React.JSX.Element {
  const codes = currenciesOf(model);
  const [chosen, setChosen] = useState<string | null>(null);
  const currency = chosen && codes.includes(chosen) ? chosen : codes[0];
  return (
    <figure className="d-ins-chart">
      <figcaption>
        <h3>{c.chartTitle}</h3>
        <p className="d-muted">{currency ? c.chartNote(currency) : c.chartEmpty}</p>
      </figcaption>
      {currency ? (
        // A long period scrolls inside its own labelled stop (focusable only while it scrolls).
        <ScrollRegion caption={c.chartTitle}>
          <Bars model={model} currency={currency} locale={locale} />
        </ScrollRegion>
      ) : null}
      {currency ? <CurrencyPick c={c} codes={codes} value={currency} onChange={setChosen} /> : null}
    </figure>
  );
}
