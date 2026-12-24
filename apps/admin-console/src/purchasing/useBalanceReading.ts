import {
  type BalanceReading,
  type SupplierInvoice,
  getBalanceReading,
  getSupplierBalance,
  requestBalanceReading,
} from "@/lib/purchasing-queries";
import { awaitsReading, isReadFromErpnext, shouldAsk } from "@/lib/purchasingBalance";
import { KeyedAttempt } from "@/lib/write-outcome";
/**
 * RTV-42: how old ERPNext's supplier balances are, for the invoices and payments screens. Opening a
 * screen that shows an amount from ERPNext asks once for a new reading, and again every minute while
 * an invoice on it waits for one; while one is awaited the
 * age is read every few seconds, and when it arrives every purchasing list is read again, so the
 * amounts on screen are never older than the time shown beside them. It never sends a payment.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { purchasingKeys } from "./usePurchasing";

const AWAITED_POLL_MS = 5_000;
const IDLE_POLL_MS = 60_000;
const READING = "balance-reading";

export interface BalanceReadingState {
  /** Undefined until read, and for a server that does not serve it yet. */
  reading?: BalanceReading;
  /** The request for a new reading, or reading its age, got no answer. */
  failed: boolean;
  asking: boolean;
  ask: () => void;
  refresh: () => void;
}

export function useBalanceReading(
  tenantId: string | null,
  invoices: readonly SupplierInvoice[],
): BalanceReadingState {
  const needed = invoices.some(isReadFromErpnext);
  const waiting = invoices.some(awaitsReading);
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  // The reading on screen when asking for another failed; a newer one makes that old news.
  const [failedOn, setFailedOn] = useState<string | null>();
  const attempt = useRef(new KeyedAttempt());
  const asked = useRef(0);
  const query = useQuery({
    queryKey: purchasingKeys.list(tenantId, READING),
    enabled: Boolean(tenantId && needed),
    retry: false,
    queryFn: async (): Promise<BalanceReading | null> => {
      const res = await getBalanceReading();
      if (res.status === 404) return null;
      if (res.status >= 400 || !res.data) throw new Error("balance-reading");
      return res.data;
    },
    refetchInterval: (q) => (q.state.data?.requestedAt ? AWAITED_POLL_MS : IDLE_POLL_MS),
  });
  const reading = query.data ?? undefined;
  const { refetch, dataUpdatedAt } = query;
  const readingAt = reading?.readingAt;

  const ask = useCallback(async (): Promise<void> => {
    setAsking(true);
    try {
      const res = await requestBalanceReading(attempt.current.keyFor("reading"));
      setFailedOn(res.status >= 400 ? (readingAt ?? null) : undefined);
      if (res.status < 500) attempt.current.settle();
    } catch {
      setFailedOn(readingAt ?? null);
    }
    setAsking(false);
    void refetch();
  }, [refetch, readingAt]);

  useEffect(() => {
    // Once when the screen opens; then at most once a minute, while an invoice waits for it.
    if (!reading || dataUpdatedAt === 0) return;
    const now = Date.now();
    if (asked.current && (!waiting || now - asked.current < IDLE_POLL_MS - 1_000)) return;
    asked.current = now;
    if (shouldAsk(reading, now)) void ask();
  }, [reading, dataUpdatedAt, waiting, ask]);

  const shown = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (readingAt === undefined) return;
    const before = shown.current;
    shown.current = readingAt;
    if (before === undefined || before === readingAt) return;
    void qc.invalidateQueries({
      queryKey: purchasingKeys.all(tenantId),
      predicate: (q) => q.queryKey[2] !== READING,
    });
  }, [readingAt, qc, tenantId]);

  return {
    reading,
    failed: query.isError || (failedOn !== undefined && failedOn === (readingAt ?? null)),
    asking,
    ask: () => void ask(),
    refresh: () => {
      if (needed) void refetch();
    },
  };
}

/** One supplier's ERPNext balance and unused credit; null from a server that does not serve it. */
export function useSupplierBalance(tenantId: string | null, supplierId: string) {
  return useQuery({
    queryKey: purchasingKeys.list(tenantId, "supplier-balance", supplierId),
    enabled: Boolean(tenantId && supplierId),
    retry: false,
    queryFn: async () => {
      const res = await getSupplierBalance(supplierId);
      if (res.status === 404) return null;
      if (res.status >= 400 || !res.data) throw new Error("supplier-balance");
      return res.data;
    },
  });
}
