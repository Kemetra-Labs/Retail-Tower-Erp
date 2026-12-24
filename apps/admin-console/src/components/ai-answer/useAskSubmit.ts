/**
 * RTV-64 (extracted from the catalog hook, RTV-56): one
 * submit of an Ask panel.
 *
 * Every submit and every retry is a new request with a FRESH `Idempotency-Key`: the key is also the
 * Gateway's quota reservation key, so a retry after a failure never replays the earlier one. The
 * outcome travels in the result; a request that threw before any status (offline, aborted) is a
 * plain `error`. Nothing here logs the request or the answer.
 */
import { newIdempotencyKey } from "@/lib/idempotency-key";
import { useMutation } from "@tanstack/react-query";
import type { RawResult } from "./outcome";
import { useTenantBound } from "./useTenantBound";

type AskState<O> = { status: "idle" | "loading" } | { status: "done"; outcome: O };

export function useAskSubmit<Q extends { question?: string }, O extends { kind: string }>(
  send: (request: Q, idempotencyKey: string) => Promise<RawResult>,
  classify: (result: RawResult) => O | { kind: "error" },
): {
  state: AskState<O | { kind: "error" }>;
  ask: (request: Q) => void;
  retry: () => void;
  /** The typed question of the last request, or undefined when it was a chip. */
  sentQuestion: string | undefined;
} {
  const bound = useTenantBound();
  const failed = { kind: "error" } as const;
  const { isPending, data, mutate, variables } = useMutation({
    mutationFn: (request: Q) =>
      bound<O | { kind: "error" }>(
        () => send(request, newIdempotencyKey()).then(classify, () => failed),
        failed,
      ),
  });
  const retry = () => {
    if (variables !== undefined) mutate(variables);
  };
  const sentQuestion = variables?.question;
  if (isPending) return { state: { status: "loading" }, ask: mutate, retry, sentQuestion };
  return {
    state: data ? { status: "done", outcome: data } : { status: "idle" },
    ask: mutate,
    retry,
    sentQuestion,
  };
}
