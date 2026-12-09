import type { BulkDismissOutcome } from "@/lib/unknown-items-queries";

/**
 * RT-724 / RT-1742 per-outcome counts of a bulk dismiss, shared by the classic queue and the VNext
 * Unmatched view: each outcome is counted as it is, never folded into "done".
 */
export interface BulkCounts {
  dismissed: number;
  alreadyReconciled: number;
  notFound: number;
  /** Ids that were sent but have no outcome in the answer: their state is not known. */
  unanswered: number;
}

export function bulkCounts(
  outcomes: ReadonlyArray<BulkDismissOutcome>,
  sent: ReadonlyArray<string> = [],
): BulkCounts {
  const answered = new Set(outcomes.map((o) => o.id));
  const count = (o: BulkDismissOutcome["outcome"]) =>
    outcomes.filter((x) => x.outcome === o).length;
  return {
    dismissed: count("dismissed"),
    alreadyReconciled: count("already_reconciled"),
    notFound: count("not_found"),
    unanswered: sent.filter((id) => !answered.has(id)).length,
  };
}
