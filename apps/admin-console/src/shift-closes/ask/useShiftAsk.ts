/**
 * RT-1849 hook: one submit of the Manager Shift & Cash Ask panel.
 *
 * Every submit and every retry is a new request with a FRESH `Idempotency-Key`: the key is also the
 * Gateway's quota reservation key, so a retry after a failure never replays the earlier one. The
 * outcome travels in the result; a request that threw before any status (offline, aborted) is a
 * plain `error`. Nothing here logs the request or the answer.
 */
import { useTenantBound } from "@/components/ai-answer/useTenantBound";
import { consoleExplainShift } from "@/lib/ai-manager-shift-queries";
import type { ManagerShiftExplainRequest } from "@/lib/ai-manager-shift-queries";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import { useMutation } from "@tanstack/react-query";
import { type ShiftOutcome, classifyShift } from "./shiftAskLogic";

export type ShiftAskState =
  | { status: "idle" | "loading" }
  | { status: "done"; outcome: ShiftOutcome };

const explain = (request: ManagerShiftExplainRequest): Promise<ShiftOutcome> =>
  consoleExplainShift(request, newIdempotencyKey()).then(
    classifyShift,
    () => ({ kind: "error" }) as const,
  );

export function useShiftAsk(): {
  state: ShiftAskState;
  ask: (request: ManagerShiftExplainRequest) => void;
  retry: () => void;
  /** The typed question of the last request, or undefined when it was a chip. */
  sentQuestion: string | undefined;
} {
  const bound = useTenantBound();
  const { isPending, data, mutate, variables } = useMutation({
    mutationFn: (request: ManagerShiftExplainRequest) =>
      bound(() => explain(request), { kind: "error" } as const),
  });
  const state: ShiftAskState = isPending
    ? { status: "loading" }
    : data
      ? { status: "done", outcome: data }
      : { status: "idle" };
  return {
    state,
    ask: mutate,
    retry: () => variables !== undefined && mutate(variables),
    sentQuestion: variables?.question,
  };
}
