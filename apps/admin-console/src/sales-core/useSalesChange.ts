/**
 * RTV-145 the one read behind «why did this store's sales change». The key carries the tenant, the
 * store and the period, so a change of any of them is a new read. Nothing is read until a store is
 * given. Errors are typed by the mapper, never raw.
 */
import {
  type SalesChange,
  type SalesChangeFailure,
  type SalesChangePeriod,
  consoleGetSalesChange,
  mapSalesChangeError,
} from "@/lib/sales-change-queries";
import { useQuery } from "@tanstack/react-query";

class ChangeFetchError extends Error {
  constructor(readonly failure: SalesChangeFailure) {
    super("sales-change");
  }
}

function failureOf(error: unknown): SalesChangeFailure | undefined {
  if (!error) return undefined;
  return error instanceof ChangeFetchError ? error.failure : { kind: "failed", retryable: false };
}

export interface SalesChangeState {
  report?: SalesChange;
  isLoading: boolean;
  error?: SalesChangeFailure;
  retry: () => void;
}

export function useSalesChange(
  tenantId: string | null,
  storeId: string | null,
  periodDays: SalesChangePeriod,
): SalesChangeState {
  const enabled = Boolean(tenantId) && storeId !== null;
  const result = useQuery<SalesChange>({
    queryKey: ["sales-change", tenantId, storeId, periodDays],
    enabled,
    queryFn: async () => {
      const res = await consoleGetSalesChange(storeId as string, periodDays);
      if (res.status !== 200 || !res.data) {
        throw new ChangeFetchError(mapSalesChangeError(res.status, res.error));
      }
      return res.data;
    },
    retry: false,
  });
  return {
    report: result.data,
    isLoading: enabled && result.isLoading,
    error: failureOf(result.error),
    retry: () => void result.refetch(),
  };
}
