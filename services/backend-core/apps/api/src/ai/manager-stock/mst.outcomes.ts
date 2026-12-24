/**
 * RTV-64 — the one outcome decided AFTER a read, as Manager Shift does (`../manager-shift/msh.outcomes.ts`):
 *
 *   not_found  the store or the product is absent, foreign or outside the caller's scope, or the store does
 *              not carry the product: the same non-disclosing 404 as the reads'.
 *
 * The evidence builder records it under the run's correlation id and fails the build; the Gateway answers
 * `evidence_unavailable` and RELEASES the reservation (never charged); the route takes the outcome (and
 * deletes it, so nothing accumulates).
 */
import { Injectable } from "@nestjs/common";

export type MstRecordedOutcome = "not_found";

@Injectable()
export class ManagerStockOutcomes {
  private readonly recorded = new Map<string, MstRecordedOutcome>();

  record(correlationId: string, outcome: MstRecordedOutcome): void {
    this.recorded.set(correlationId, outcome);
  }

  /** The outcome recorded for this run, removed on read. */
  take(correlationId: string): MstRecordedOutcome | null {
    const outcome = this.recorded.get(correlationId) ?? null;
    this.recorded.delete(correlationId);
    return outcome;
  }
}

/** Thrown by the evidence builder after recording an outcome: it ends the build, releasing the reservation. */
export class MstRecordedStop extends Error {
  constructor(readonly outcome: MstRecordedOutcome) {
    super(`stock evidence stopped: ${outcome}`);
    this.name = "MstRecordedStop";
  }
}
