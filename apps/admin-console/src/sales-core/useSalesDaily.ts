/**
 * RT-821 (VIZ-3) the one read behind the daily report: `consoleGetSalesSummary`
 * for the scope header's store, or for the whole scope. Scope-keyed by the
 * active tenant AND store, and the key carries the whole query, so a scope or
 * range change is a new read and never mixes with the previous one. One page
 * only: a later page of stores is never walked (RT-751 AC 4, no stitching).
 *
 * Errors are typed by the RT-818 mapper, never raw.
 */
import {
  type SalesSummary,
  type SalesSummaryErrorRender,
  type SalesSummaryQuery,
  consoleGetSalesSummary,
  mapSalesSummaryError,
} from "@/lib/sales-summary-queries";
import type { SaleScope } from "@/sales-core/useSales";
import { useQuery } from "@tanstack/react-query";

class SummaryFetchError extends Error {
  constructor(readonly render: SalesSummaryErrorRender) {
    super("sales-summary");
  }
}

const UNEXPECTED: SalesSummaryErrorRender = { kind: "generic", messageKey: "errors.generic" };

/** The typed render of a failed read; anything unexpected is the generic error. */
function renderOf(failure: unknown): SalesSummaryErrorRender | undefined {
  if (!failure) return undefined;
  return failure instanceof SummaryFetchError ? failure.render : UNEXPECTED;
}

/** The reports that read the sales summary; each keeps its own cache entry. */
type SummaryReport = "daily" | "posting-health";

const summaryQueryKey = (
  report: SummaryReport,
  scope: SaleScope,
  query: SalesSummaryQuery | null,
) => ["sales-summary", report, scope.tenantId, scope.activeStoreId, query] as const;

export interface SalesDailyState {
  summary?: SalesSummary;
  isLoading: boolean;
  error?: SalesSummaryErrorRender;
  retry: () => void;
}

/** One report's summary read for a valid range; `null` reads nothing. */
export function useSalesSummaryRead(
  report: SummaryReport,
  scope: SaleScope,
  query: SalesSummaryQuery | null,
): SalesDailyState {
  const enabled = Boolean(scope.tenantId) && query !== null;
  const result = useQuery<SalesSummary>({
    queryKey: summaryQueryKey(report, scope, query),
    enabled,
    queryFn: async () => {
      const sent = query as SalesSummaryQuery;
      const res = await consoleGetSalesSummary(sent);
      if (res.status !== 200 || !res.data) {
        throw new SummaryFetchError(
          mapSalesSummaryError({ status: res.status, error: res.error, query: sent }),
        );
      }
      return res.data;
    },
    retry: false,
  });
  return {
    summary: result.data,
    isLoading: enabled && result.isLoading,
    error: renderOf(result.error),
    retry: () => void result.refetch(),
  };
}

/** The daily report read for a valid range; `null` reads nothing. */
export function useSalesDaily(scope: SaleScope, query: SalesSummaryQuery | null): SalesDailyState {
  return useSalesSummaryRead("daily", scope, query);
}
