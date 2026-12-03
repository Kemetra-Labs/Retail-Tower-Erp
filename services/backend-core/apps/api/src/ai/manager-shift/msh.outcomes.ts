/**
 * RT-1696 — the outcome decided AFTER a read, as Manager Ops and Manager Catalog do: the Gateway's
 * tier-0 path has no "refuse after evidence" result, and RT-1696 does not change the shared Gateway.
 *
 *   not_found  the shift is absent, foreign or outside the caller's scope (or outside the stores the
 *              request selected), or a store is not live: the route answers the same non-disclosing
 *              404 as an out-of-scope store.
 *
 * The evidence builder records the outcome under the run's correlation id and fails the build; the
 * Gateway answers `evidence_unavailable` and RELEASES the reservation (never charged); the route takes
 * the recorded outcome (and deletes it, so nothing accumulates).
 */
import { Injectable } from "@nestjs/common";

export type MshRecordedOutcome = "not_found";

@Injectable()
export class ManagerShiftOutcomes {
  private readonly recorded = new Map<string, MshRecordedOutcome>();

  record(correlationId: string, outcome: MshRecordedOutcome): void {
    this.recorded.set(correlationId, outcome);
  }

  /** The outcome recorded for this run, removed on read. */
  take(correlationId: string): MshRecordedOutcome | null {
    const outcome = this.recorded.get(correlationId) ?? null;
    this.recorded.delete(correlationId);
    return outcome;
  }
}

/** Thrown by the evidence builder after recording an outcome: it ends the build, releasing the reservation. */
export class MshRecordedStop extends Error {
  constructor(readonly outcome: MshRecordedOutcome) {
    super(`shift evidence stopped: ${outcome}`);
    this.name = "MshRecordedStop";
  }
}
