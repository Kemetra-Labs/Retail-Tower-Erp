/**
 * RT-1667 — the one answer refusal that is decided AFTER a read: `sale_not_found`. The first read of
 * OPS-03 / OPS-04 (the sale's sync status, E1 order) answers 404 for a sale that is absent, in another
 * store or in another tenant, and the three are one refusal with identical text.
 *
 * The Gateway's tier-0 path has no "refuse after evidence" result (a preflight refusal happens before
 * the reservation; a strict output schema cannot be a union), and RT-1667 does not change the shared
 * Gateway. So the evidence builder records the refusal here under the run's correlation id and fails
 * the build; the Gateway answers `evidence_unavailable` and RELEASES the reservation (never charged),
 * and the route then takes the recorded code and answers the `refusal` instead. Each entry is taken
 * (and deleted) by the route of the same request, so nothing accumulates.
 */
import { Injectable } from "@nestjs/common";

export const SALE_NOT_FOUND = "sale_not_found" as const;

@Injectable()
export class ManagerOpsOutcomes {
  private readonly refused = new Map<string, typeof SALE_NOT_FOUND>();

  record(correlationId: string): void {
    this.refused.set(correlationId, SALE_NOT_FOUND);
  }

  /** The refusal recorded for this run, removed on read. */
  take(correlationId: string): typeof SALE_NOT_FOUND | null {
    const code = this.refused.get(correlationId) ?? null;
    this.refused.delete(correlationId);
    return code;
  }
}

/** Thrown by the evidence builder after recording `sale_not_found`: it ends the build, releasing the reservation. */
export class MoxSaleNotFound extends Error {
  constructor() {
    super("sale not found in the caller's scope");
    this.name = "MoxSaleNotFound";
  }
}
