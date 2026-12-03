/**
 * RT-1689 — the outcomes decided AFTER a read, as Manager Ops does for `sale_not_found`
 * (`../manager-ops/mox.outcomes.ts`): the Gateway's tier-0 path has no "refuse after evidence" result,
 * and RT-1689 does not change the shared Gateway.
 *
 *   import_not_current  the batch is `draft`, `cancelled`, `expired` (or another state with no current
 *                       outcomes), or its rows were purged (amendment §5);
 *   not_found           the batch or the run is absent in the caller's tenant: the route answers the
 *                       same non-disclosing 404 as an out-of-scope store.
 *
 * The evidence builder records the outcome under the run's correlation id and fails the build; the
 * Gateway answers `evidence_unavailable` and RELEASES the reservation (never charged); the route takes
 * the recorded outcome (and deletes it, so nothing accumulates).
 */
import { Injectable } from "@nestjs/common";

export type McxRecordedOutcome = "import_not_current" | "not_found";

@Injectable()
export class ManagerCatalogOutcomes {
  private readonly recorded = new Map<string, McxRecordedOutcome>();

  record(correlationId: string, outcome: McxRecordedOutcome): void {
    this.recorded.set(correlationId, outcome);
  }

  /** The outcome recorded for this run, removed on read. */
  take(correlationId: string): McxRecordedOutcome | null {
    const outcome = this.recorded.get(correlationId) ?? null;
    this.recorded.delete(correlationId);
    return outcome;
  }
}

/** Thrown by the evidence builder after recording an outcome: it ends the build, releasing the reservation. */
export class McxRecordedStop extends Error {
  constructor(readonly outcome: McxRecordedOutcome) {
    super(`catalog evidence stopped: ${outcome}`);
    this.name = "McxRecordedStop";
  }
}
