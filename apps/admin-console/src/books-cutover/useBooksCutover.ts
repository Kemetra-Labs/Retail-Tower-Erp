/**
 * RT-1704 hooks: one TanStack Query read of the tenant's books cutover, and
 * the owner's submit.
 *
 * The read travels as a result (`BooksCutoverRead`), never a thrown error.
 * After a saved submit the answer replaces the cached read; after any other
 * answer the read is fetched again so the screen shows the server's state.
 * The `Idempotency-Key` is tied to the body (`reuseOrNewKey`): a retry of the
 * same batch after no answer, a 425 or a 429 reuses it, so the server replays
 * instead of writing a second batch. A send whose result stayed unknown is not
 * hidden by a later refusal (`earlierUnknown`), until something is saved or the
 * batch it was for has been replaced.
 */
import {
  type OlderPurchases,
  type SubmitBooksCutoverBody,
  consoleGetBooksCutover,
  consoleGetOlderPurchases,
  consoleSubmitBooksCutoverBatch,
} from "@/lib/books-cutover-queries";
import { type KeyedAttempt, reuseOrNewKey } from "@/lib/idempotency-key";
import { leavesDoubt } from "@/lib/write-answer";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import {
  type BooksCutoverRead,
  type SettledSubmit,
  type SubmitOutcome,
  classifyRead,
  classifySubmit,
  keepsKey,
} from "./booksCutoverLogic";
import { waitsOnServer } from "./openingRecovery";

export const cutoverKey = (tenantId: string) => ["books-cutover", tenantId] as const;

/** While only the Connector or time moves the batch, the status is read again by itself. */
const WAITING_POLL_MS = 30_000;

/** Whether a failed read may be a passing fault, so that waiting goes on through it. */
function isPassing(read: BooksCutoverRead): boolean {
  return read.kind === "error" && (read.status === 0 || read.status === 429 || read.status >= 500);
}

export function useBooksCutoverQuery(tenantId: string) {
  // The last good read's word: a passing fault must not stop a page that says it updates by itself.
  const waiting = useRef(false);
  return useQuery({
    queryKey: cutoverKey(tenantId),
    queryFn: async (): Promise<BooksCutoverRead> => {
      try {
        return classifyRead(await consoleGetBooksCutover(tenantId));
      } catch {
        return { kind: "error", status: 0 };
      }
    },
    retry: false,
    staleTime: 30_000,
    refetchInterval: ({ state: { data } }) => {
      if (data?.kind === "ok") waiting.current = waitsOnServer(data.cutover);
      else if (data && !isPassing(data)) waiting.current = false;
      return waiting.current ? WAITING_POLL_MS : false;
    },
  });
}

export type OlderPurchasesRead =
  | { kind: "loading" }
  | { kind: "error"; retry: () => void }
  | { kind: "ok"; older: OlderPurchases };

const NONE_OLDER: OlderPurchases = { startDate: null, invoices: [], receivedNotBilled: "0" };

/**
 * RTV-127: what is still open on the purchases from before the start. Asked only with a start
 * date; its key sits under the cutover's, so a refused send reads it again.
 */
export function useOlderPurchases(tenantId: string, enabled: boolean): OlderPurchasesRead {
  const query = useQuery({
    queryKey: [...cutoverKey(tenantId), "older-purchases"],
    queryFn: async (): Promise<OlderPurchases> => {
      const answer = await consoleGetOlderPurchases(tenantId);
      // A server from before 1.6.0 has no such list and asks for none of it.
      if (answer.status === 404) return NONE_OLDER;
      if (answer.status !== 200 || !answer.data) throw new Error("older_purchases_unread");
      return answer.data;
    },
    enabled,
    retry: false,
    staleTime: 30_000,
  });
  const { data, isError, refetch } = query;
  // Stable while its content is: the form's batch is computed from it.
  return useMemo((): OlderPurchasesRead => {
    if (!enabled) return { kind: "ok", older: NONE_OLDER };
    // A failed re-read wins over what was read before: the figures may have changed.
    if (isError) return { kind: "error", retry: () => void refetch() };
    if (data) return { kind: "ok", older: data };
    return { kind: "loading" };
  }, [enabled, data, isError, refetch]);
}

export interface BooksCutoverSubmit {
  submit: (body: SubmitBooksCutoverBody) => Promise<SettledSubmit>;
  pending: boolean;
}

export function useBooksCutoverSubmit(tenantId: string): BooksCutoverSubmit {
  const queryClient = useQueryClient();
  const attempt = useRef<KeyedAttempt | null>(null);
  /** The batch that a send of unknown result was to replace (null: the first batch). */
  const doubt = useRef<{ expectedBatchId: string | null } | null>(null);
  const mutation = useMutation({
    mutationFn: async (body: SubmitBooksCutoverBody): Promise<SettledSubmit> => {
      const current = reuseOrNewKey(attempt.current, JSON.stringify(body));
      attempt.current = current;
      let outcome: SubmitOutcome;
      try {
        outcome = classifySubmit(await consoleSubmitBooksCutoverBatch(tenantId, body, current.key));
      } catch {
        outcome = { kind: "failed" };
      }
      if (!keepsKey(outcome)) attempt.current = null;
      const expectedBatchId = body.expectedBatchId ?? null;
      const earlierUnknown =
        outcome.kind !== "saved" && doubt.current?.expectedBatchId === expectedBatchId;
      if (leavesDoubt(outcome)) doubt.current = { expectedBatchId };
      else if (!earlierUnknown) doubt.current = null;
      return { ...outcome, earlierUnknown };
    },
    onSuccess: (outcome) => {
      if (outcome.kind === "saved") {
        const read: BooksCutoverRead = { kind: "ok", cutover: outcome.cutover };
        queryClient.setQueryData(cutoverKey(tenantId), read);
        return;
      }
      void queryClient.invalidateQueries({ queryKey: cutoverKey(tenantId) });
    },
  });
  return { submit: mutation.mutateAsync, pending: mutation.isPending };
}
