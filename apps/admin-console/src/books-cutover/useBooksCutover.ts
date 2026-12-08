/**
 * RT-1704 hooks: one TanStack Query read of the tenant's books cutover, and
 * the owner's submit.
 *
 * The read travels as a result (`BooksCutoverRead`), never a thrown error.
 * After a saved submit the answer replaces the cached read; after any other
 * answer the read is fetched again so the screen shows the server's state.
 * The `Idempotency-Key` is tied to the body (`reuseOrNewKey`): a retry of the
 * same batch after no answer, a 425 or a 429 reuses it, so the server replays
 * instead of writing a second batch.
 */
import {
  type SubmitBooksCutoverBody,
  consoleGetBooksCutover,
  consoleSubmitBooksCutoverBatch,
} from "@/lib/books-cutover-queries";
import { type KeyedAttempt, reuseOrNewKey } from "@/lib/idempotency-key";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import {
  type BooksCutoverRead,
  type SubmitOutcome,
  classifyRead,
  classifySubmit,
  keepsKey,
} from "./booksCutoverLogic";

const cutoverKey = (tenantId: string) => ["books-cutover", tenantId] as const;

export function useBooksCutoverQuery(tenantId: string) {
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
  });
}

export interface BooksCutoverSubmit {
  submit: (body: SubmitBooksCutoverBody) => Promise<SubmitOutcome>;
  pending: boolean;
}

export function useBooksCutoverSubmit(tenantId: string): BooksCutoverSubmit {
  const queryClient = useQueryClient();
  const attempt = useRef<KeyedAttempt | null>(null);
  const mutation = useMutation({
    mutationFn: async (body: SubmitBooksCutoverBody): Promise<SubmitOutcome> => {
      const current = reuseOrNewKey(attempt.current, JSON.stringify(body));
      attempt.current = current;
      let outcome: SubmitOutcome;
      try {
        outcome = classifySubmit(await consoleSubmitBooksCutoverBatch(tenantId, body, current.key));
      } catch {
        outcome = { kind: "failed" };
      }
      if (!keepsKey(outcome)) attempt.current = null;
      return outcome;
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
