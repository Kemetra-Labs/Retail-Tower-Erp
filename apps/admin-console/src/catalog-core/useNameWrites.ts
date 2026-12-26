/**
 * The write hooks brands and categories share (react-query): a keyed create, and a change (rename
 * or retire) of one row. A settled answer that says the list moved reads it again.
 */
import { KeyedAttempt } from "@/lib/write-outcome";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import type { NameWriteOutcome } from "./nameWrite";

type ListKey = readonly unknown[];

/** Create: one key per name; a retry after a lost answer replays the stored 201. */
export function useCreateName<O extends NameWriteOutcome>(
  listKey: ListKey,
  send: (name: string, idempotencyKey: string) => Promise<O>,
) {
  const qc = useQueryClient();
  const attempt = useRef(new KeyedAttempt());
  return useMutation({
    mutationFn: async (name: string): Promise<O> => {
      const outcome = await send(name, attempt.current.keyFor(name));
      const undecided =
        outcome.kind === "uncertain" || (outcome.kind === "failed" && outcome.throttled);
      if (!undecided) attempt.current.settle();
      return outcome;
    },
    onSuccess: (outcome) => {
      if (outcome.kind === "ok") void qc.invalidateQueries({ queryKey: listKey });
    },
  });
}

/** Rename or retire. A change also shows on products, so their reads are dropped too. */
export function useChangeName<I, O extends NameWriteOutcome>(
  listKey: ListKey,
  send: (input: I) => Promise<O>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: (outcome) => {
      if (outcome.kind === "ok" || outcome.kind === "stale" || outcome.kind === "gone") {
        void qc.invalidateQueries({ queryKey: listKey });
      }
      if (outcome.kind === "ok") void qc.invalidateQueries({ queryKey: ["catalog", "products"] });
    },
  });
}
