/**
 * RT-1850 hook: one submit of the sync-doctor Ask panel.
 *
 * Every submit and every retry is a new request with a FRESH `Idempotency-Key`: the key is also the
 * Gateway's quota reservation key, so a retry after a failure never replays the earlier one. The
 * outcome travels in the result with the request that produced it (OPS-06 explains that request); a
 * request that threw before any status (offline, aborted) is a plain `error`. Nothing here logs the
 * request or the answer.
 */
import { useTenantBound } from "@/components/ai-answer/useTenantBound";
import { type ManagerOpsExplainRequest, consoleExplainOps } from "@/lib/ai-manager-ops-queries";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import { useMutation } from "@tanstack/react-query";
import { type OpsOutcome, classifyOps } from "./opsAskLogic";

export type OpsAskState =
  | { status: "idle" | "loading" }
  | { status: "done"; outcome: OpsOutcome; sent: ManagerOpsExplainRequest };

const explain = (
  sent: ManagerOpsExplainRequest,
): Promise<{ outcome: OpsOutcome; sent: ManagerOpsExplainRequest }> =>
  consoleExplainOps(sent, newIdempotencyKey()).then(
    (result) => ({ outcome: classifyOps(result), sent }),
    () => ({ outcome: { kind: "error" } as const, sent }),
  );

export function useOpsAsk(): {
  state: OpsAskState;
  ask: (request: ManagerOpsExplainRequest) => void;
  retry: () => void;
  /** The typed question of the last request, or undefined when it was a chip. */
  sentQuestion: string | undefined;
} {
  const bound = useTenantBound();
  const { isPending, data, mutate, variables } = useMutation({
    mutationFn: (sent: ManagerOpsExplainRequest) =>
      bound(() => explain(sent), { outcome: { kind: "error" } as const, sent }),
  });
  const state: OpsAskState = isPending
    ? { status: "loading" }
    : data
      ? { status: "done", ...data }
      : { status: "idle" };
  return {
    state,
    ask: mutate,
    retry: () => variables !== undefined && mutate(variables),
    sentQuestion: variables?.question,
  };
}
