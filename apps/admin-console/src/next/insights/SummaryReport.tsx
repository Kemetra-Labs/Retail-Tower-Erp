import type { SalesSummary } from "@/lib/sales-summary-queries";
import {
  DEFAULT_COMPLETED_DAYS,
  type DailyRange,
  addDays,
  buildSummaryQuery,
  rangeFromSearch,
  rangeToSearch,
  validateRange,
} from "@/sales-core/dailyLogic";
import type { SaleScope } from "@/sales-core/useSales";
import { useSalesSummaryRead } from "@/sales-core/useSalesDaily";
import type { ReactNode } from "react";
import { useSearchParams } from "react-router";
import { LoadingPanel } from "../workspace";
import { RangeFilter } from "./RangeFilter";
import type { InsightsCopy } from "./copy";
import { Failure, summaryFieldError } from "./parts";

/**
 * RT-1781/RT-1783 the frame of an Insights report on the sales-summary read (By day, Posting): the
 * period in the URL (`from`, `to`, the classic default of 7 completed days and today), the read under
 * the report's own key, and the shared loading and failure states. An invalid period sends nothing.
 */
export function SummaryReport({
  c,
  report,
  scope,
  today,
  children,
}: Readonly<{
  c: InsightsCopy;
  report: Parameters<typeof useSalesSummaryRead>[0];
  scope: SaleScope;
  today: string;
  children: (summary: SalesSummary) => ReactNode;
}>): React.JSX.Element {
  const [search, setSearch] = useSearchParams();
  const range: DailyRange = rangeFromSearch(search) ?? {
    from: addDays(today, -DEFAULT_COMPLETED_DAYS),
    to: today,
  };
  const invalid = Object.keys(validateRange(range)).length > 0;
  const query = invalid ? null : buildSummaryQuery(range, scope.activeStoreId);
  const read = useSalesSummaryRead(report, scope, query);
  const body = () => {
    if (query === null || !scope.tenantId) return null;
    if (read.error) return <Failure c={c} error={read.error} retry={read.retry} />;
    if (!read.summary) return <LoadingPanel label={c.loadingLabel} height={260} />;
    return children(read.summary);
  };
  return (
    <div className="d-stack">
      <RangeFilter
        c={c}
        range={range}
        today={today}
        serverError={summaryFieldError(read.error)}
        onApply={(next) => setSearch(rangeToSearch(next))}
      />
      {body()}
    </div>
  );
}
