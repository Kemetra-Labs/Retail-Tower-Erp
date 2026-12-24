import { type Locale, useT } from "@/i18n";
import { validateCashierRange } from "@/lib/cashierExceptionsLogic";
import { dateTimeYearLabel, shortDate } from "../today/format";
import { RangeFilter } from "./RangeFilter";
import type { InsightsCopy } from "./copy";

/**
 * The parts the two cash review reports share (RT-1838 cashier exceptions, RTV-144 cash
 * differences): the 92-day period filter and the context line.
 */

/** The period filter; a server 400 about the period lands at the To field. */
export function ReviewRange({
  c,
  today,
  range,
  rejected,
  onApply,
}: Readonly<{
  c: InsightsCopy;
  today: string;
  range: { from: string; to: string };
  rejected: boolean;
  onApply: (search: URLSearchParams) => void;
}>): React.JSX.Element {
  const t = useT();
  return (
    <RangeFilter
      c={c}
      validate={validateCashierRange}
      note={t("cashierExceptions.range.note")}
      serverError={rejected ? "cashierExceptions.range.rejected" : undefined}
      today={today}
      range={range}
      onApply={(next) => onApply(new URLSearchParams({ from: next.from, to: next.to }))}
    />
  );
}

/** The line under a report's heading: the store (or all stores), the period and as of. */
export function ScopeContext({
  facts,
  storeName,
  locale,
}: Readonly<{
  facts: { from: string; to: string; asOf: string };
  storeName: string | null;
  locale: Locale;
}>): React.JSX.Element {
  const t = useT();
  const parts = [
    storeName
      ? t("cashierExceptions.context.store", { name: storeName })
      : t("cashierExceptions.context.allStores"),
    t.rich("cashierExceptions.context.period", {
      from: <bdi className="d-tnum">{shortDate(facts.from, locale)}</bdi>,
      to: <bdi className="d-tnum">{shortDate(facts.to, locale)}</bdi>,
    }),
    t.rich("metrics.context.asOf", {
      asOf: <bdi className="d-tnum">{dateTimeYearLabel(facts.asOf, locale)}</bdi>,
    }),
  ];
  return (
    <p className="d-muted d-ins-context d-cx-pad">
      {parts.flatMap((p, i) => [i > 0 ? " · " : null, p])}
    </p>
  );
}
