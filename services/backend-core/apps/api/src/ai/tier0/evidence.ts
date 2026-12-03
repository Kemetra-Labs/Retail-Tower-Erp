/**
 * RT-1696 — what a source reader of a Tier-0 evidence build gets, shared by Manager Catalog and
 * Manager Shift: the caller's session tenant and context, the run params, the evidence built so far,
 * the clock, and a `stop` that records an outcome decided by a read and ends the build (the Gateway
 * then answers `evidence_unavailable` and releases the reservation; the route takes the outcome).
 */
import type { ResolvedContext } from "../../context";
import type { AiEvidenceBuildInput } from "../gateway/ai-gateway.types";

export interface Tier0ReadCtx<P, B, O> {
  readonly tenantId: string;
  readonly context: ResolvedContext;
  readonly request: P;
  readonly built: B;
  now(): string;
  /** Records an outcome decided by a read and ends the build. */
  stop(outcome: O): never;
}

export function tier0ReadCtx<P, B, O>(
  input: AiEvidenceBuildInput,
  run: { readonly tenantId: string; readonly request: P; readonly built: B },
  clock: () => Date,
  outcomes: { record(correlationId: string, outcome: O): void },
  stopError: (outcome: O) => Error,
): Tier0ReadCtx<P, B, O> {
  return {
    ...run,
    context: input.ctx,
    now: () => clock().toISOString(),
    stop: (outcome) => {
      outcomes.record(input.correlationId, outcome);
      throw stopError(outcome);
    },
  };
}
