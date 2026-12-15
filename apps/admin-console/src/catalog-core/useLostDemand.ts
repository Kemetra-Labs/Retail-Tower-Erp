/**
 * RT-1835 the one read behind Insights › Lost demand: `consoleGetLostDemandSummary` for the scope
 * header's store, or for the whole scope. Scope-keyed by the active tenant AND store, and the key
 * carries the whole query, so a scope, range, grouping or reason change is a new read and never mixes
 * with the previous one. Read on view load, apply and Refresh only: never on a timer.
 *
 * Errors are typed by the RT-1835 mapper, never raw.
 */
import {
  type LostDemandErrorRender,
  type LostDemandQuery,
  type LostDemandSummary,
  consoleGetLostDemandSummary,
  mapLostDemandError,
} from "@/lib/lost-demand-queries";
import { useQuery } from "@tanstack/react-query";

interface LostDemandScope {
  tenantId: string | null;
  activeStoreId: string | null;
}

class LostDemandFetchError extends Error {
  constructor(readonly render: LostDemandErrorRender) {
    super("lost-demand");
  }
}

const UNEXPECTED: LostDemandErrorRender = { kind: "generic", messageKey: "errors.generic" };

const lostDemandQueryKey = (scope: LostDemandScope, query: LostDemandQuery | null) =>
  ["lost-demand", scope.tenantId, scope.activeStoreId, query] as const;

interface LostDemandState {
  summary?: LostDemandSummary;
  isLoading: boolean;
  error?: LostDemandErrorRender;
  retry: () => void;
}

/** The lost-demand summary for a valid query; `null` reads nothing. */
export function useLostDemand(
  scope: LostDemandScope,
  query: LostDemandQuery | null,
): LostDemandState {
  const enabled = Boolean(scope.tenantId) && query !== null;
  const result = useQuery<LostDemandSummary>({
    queryKey: lostDemandQueryKey(scope, query),
    enabled,
    queryFn: async () => {
      const sent = query as LostDemandQuery;
      const res = await consoleGetLostDemandSummary(sent);
      if (res.status !== 200 || !res.data) {
        throw new LostDemandFetchError(
          mapLostDemandError({ status: res.status, error: res.error, query: sent }),
        );
      }
      return res.data;
    },
    retry: false,
  });
  const failure = result.error;
  return {
    summary: result.data,
    isLoading: enabled && result.isLoading,
    error: failure
      ? failure instanceof LostDemandFetchError
        ? failure.render
        : UNEXPECTED
      : undefined,
    retry: () => void result.refetch(),
  };
}
