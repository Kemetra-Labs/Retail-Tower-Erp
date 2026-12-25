import { type Locale, type MessageKey, useT } from "@/i18n";
import {
  type MetricId,
  type SalesKpis,
  beforeStartCount,
  isSystemMetric,
} from "@/lib/metricRegistry";
import type { DayState } from "@/sales-core/dailyLogic";
import { Amt } from "../sales/parts";
import { fmtInt, shortDate } from "../today/format";

/**
 * RT-1781 the cells of the By day report's tables and day panel, on the shared metric registry. A
 * money cell is the count, then one line per currency (never added across currencies); a status cell
 * is the served parts in words. A day the read lacks is the word Unknown, never 0. Nothing calculates.
 */
export type MoneyMetric = "receivedSales" | "voids" | "returns" | "legacyRefunds";
export const MONEY: readonly MoneyMetric[] = ["receivedSales", "voids", "returns", "legacyRefunds"];
const STATUS: readonly MetricId[] = ["syncStatus", "erpPosting", "shiftCloses"];

/** The status columns a role sees: sync and posting are system detail (owner, tenant_admin). */
export function statusMetrics(sys: boolean): readonly MetricId[] {
  return sys ? STATUS : STATUS.filter((m) => !isSystemMetric(m));
}

const MARK: Readonly<Record<Exclude<DayState, "complete">, MessageKey>> = {
  "so-far": "metrics.context.soFar",
  "not-begun": "salesDaily.row.notBegun",
};

/** A day's state in words, unless complete; never colour alone. */
function DayMark({ state }: Readonly<{ state: DayState }>): React.JSX.Element | null {
  const t = useT();
  if (state === "complete") return null;
  return <span className="d-tag d-ins-mark">{t(MARK[state])}</span>;
}

export function DayLabel({
  date,
  state,
  locale,
}: Readonly<{ date: string; state: DayState; locale: Locale }>): React.JSX.Element {
  return (
    <>
      <bdi className="d-tnum">{shortDate(date, locale)}</bdi> <DayMark state={state} />
    </>
  );
}

export function Unknown(): React.JSX.Element {
  const t = useT();
  return <span className="d-muted">{t("metrics.claim.unknown")}</span>;
}

/** A served count; a missing one is the word Unknown, never 0 (Posting, RT-1835 lost demand). */
export function Count({
  value,
}: Readonly<{ value: number | null | undefined }>): React.JSX.Element {
  if (value === null || value === undefined) return <Unknown />;
  return <span className="d-num">{fmtInt(value)}</span>;
}

function MoneyCell({
  kpis,
  metric,
}: Readonly<{ kpis: SalesKpis | null; metric: MoneyMetric }>): React.JSX.Element {
  if (!kpis) return <Unknown />;
  const facts = kpis[metric];
  return (
    <>
      <span className="d-num">{fmtInt(facts.count)}</span>
      {facts.byCurrency.map((line) => (
        <div key={line.currencyCode}>
          <Amt value={line.total} code={line.currencyCode} />
        </div>
      ))}
    </>
  );
}

type Part = readonly [MessageKey, number];
type Sync = SalesKpis["syncStatus"];
type Posting = SalesKpis["erpPosting"];

const SYNC_PARTS: ReadonlyArray<readonly [MessageKey, keyof Sync]> = [
  ["metrics.part.captured", "captured"],
  ["metrics.part.synced", "synced"],
  ["metrics.part.failedRetryable", "failedRetryable"],
  ["metrics.part.failedNeedsRepair", "failedNeedsRepair"],
];
const POSTING_PARTS: ReadonlyArray<readonly [MessageKey, keyof Posting]> = [
  ["metrics.part.posted", "posted"],
  ["metrics.part.pending", "pending"],
  ["metrics.part.failed", "failed"],
  ["metrics.part.unknown", "unknown"],
];

/** The served parts of a status figure, in the classic order. */
function partsOf(metric: MetricId, kpis: SalesKpis): readonly Part[] {
  if (metric === "syncStatus") return SYNC_PARTS.map(([k, f]) => [k, kpis.syncStatus[f]]);
  if (metric === "erpPosting") {
    const parts: Part[] = POSTING_PARTS.map(([k, f]) => [k, kpis.erpPosting[f]]);
    const history = beforeStartCount(kpis);
    return history > 0 ? [...parts, ["metrics.part.beforeBooksStart", history]] : parts;
  }
  const { normal, forced, withVariance, approvalMissing: a } = kpis.shiftCloses;
  return [
    ["metrics.part.normal", normal],
    ["metrics.part.forced", forced],
    ["metrics.part.withVariance", withVariance],
    ["metrics.part.approvalMissing.yes", a.yes],
    ["metrics.part.approvalMissing.no", a.no],
    ["metrics.part.approvalMissing.unknown", a.unknown],
  ];
}

export function StatusCell({
  kpis,
  metric,
}: Readonly<{ kpis: SalesKpis | null; metric: MetricId }>): React.JSX.Element {
  const t = useT();
  if (!kpis) return <Unknown />;
  return (
    <>
      {metric === "shiftCloses" ? (
        <span className="d-num">{fmtInt(kpis.shiftCloses.count)}</span>
      ) : null}
      <ul className="d-ins-parts">
        {partsOf(metric, kpis).map(([label, count]) => (
          <li key={label}>
            {t(label)}: <span className="d-num">{fmtInt(count)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

const isMoney = (m: MetricId): m is MoneyMetric => (MONEY as readonly MetricId[]).includes(m);

/** A money or a status figure, by its metric. */
export function MetricCell({
  kpis,
  metric,
}: Readonly<{ kpis: SalesKpis | null; metric: MetricId }>): React.JSX.Element {
  return isMoney(metric) ? (
    <MoneyCell kpis={kpis} metric={metric} />
  ) : (
    <StatusCell kpis={kpis} metric={metric} />
  );
}
