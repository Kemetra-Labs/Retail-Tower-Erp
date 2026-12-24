/**
 * RT-428 — the pending-aware class of one (store, product) line of a tenant
 * with activated sale effects (RT-289 DC-7; Reconciliation 923–930).
 *
 *   expected_erp_book = operational_position − Σ(pending ERP terms) − Σ(pending Retail terms)
 *
 * The exact-decimal sums are computed in SQL (NUMERIC, never a JS number, §III);
 * this function only orders the checks and compares canonical strings. It is
 * explanatory: it never changes an effect or ERP stock.
 */
import { canonicalDecimal } from "./canonical-decimal";

/** The classes a pending-aware line can take (014 vocabulary + 927–929 + UOM). */
export type PendingAwareClass =
  | "match"
  | "expected_pending_erp"
  | "expected_pending_retail"
  | "erp_snapshot_stale"
  | "quantity_divergence"
  | "uom_mismatch"
  | "unmapped_item"
  | "dp2_only"
  | "negative_balance_flagged";

export interface PendingAwareLine {
  /** Anchor quantity plus every effect recorded since the anchor. */
  readonly operationalPosition: string;
  /** Σ effects with an ERP intent ERPNext has not booked (pending, rejected, reconciliation_required). */
  readonly pendingErp: string;
  /** Σ Retail effects with no ERP intent yet (not_posted). */
  readonly pendingRetail: string;
  /** operationalPosition − pendingErp − pendingRetail. */
  readonly expectedErpBook: string;
  /** The Bin quantity; undefined when the snapshot has no entry for the product. */
  readonly binQty: string | undefined;
  readonly hasConfirmedMap: boolean;
  /** The operational unit differs from the Bin stock UOM (M-6). */
  readonly uomMismatch: boolean;
  /** The snapshot was read before an effect's erp_confirmed_at (929). */
  readonly snapshotStale: boolean;
  /** RTV-40: on hand differs from the position since before the switch, and no count has settled it. */
  readonly unsettledSinceSwitch: boolean;
  /** RTV-41: the book ERPNext holds if a count document took in the movements it has yet to book; null when none did. */
  readonly expectedAfterCount: string | null;
}

/**
 * Why a line is not in sync, in `detail.reasons`: the old difference only, a fault in ERPNext's book, or both; or, instead
 * of that fault, movements a count already took in (RTV-41).
 */
export type PendingAwareReason = "erp_book_differs" | "not_settled_since_switch" | "pending_covered_by_count";

const isZero = (value: string): boolean => canonicalDecimal(value) === "0";

/**
 * Order: negative, unmapped, presence, UOM (never a quantity class), then the
 * expected-book compare: equal → in sync or the pending term that explains the
 * gap; unequal → stale snapshot, else unexplained divergence.
 *
 * RTV-40: with an unsettled switch difference one of the two quantities is known to be wrong, so the line is never in
 * sync, whatever explains ERPNext's side, and "negative" is not judged: the position it would be judged on is the unsure one.
 */
export function classifyPendingAware(line: PendingAwareLine): PendingAwareClass {
  if (!line.unsettledSinceSwitch && canonicalDecimal(line.operationalPosition).startsWith("-")) return "negative_balance_flagged";
  if (!line.hasConfirmedMap) return "unmapped_item";
  if (line.binQty === undefined) return "dp2_only";
  if (line.uomMismatch) return "uom_mismatch";
  return compareExpectedBook(line, line.binQty);
}

/** The expected-book compare of a mapped line with a Bin entry in the same unit. */
function compareExpectedBook(line: PendingAwareLine, binQty: string): PendingAwareClass {
  if (bookDiffers(line, binQty)) return line.snapshotStale ? "erp_snapshot_stale" : "quantity_divergence";
  if (line.unsettledSinceSwitch) return "quantity_divergence";
  if (!isZero(line.pendingErp)) return "expected_pending_erp";
  return isZero(line.pendingRetail) ? "match" : "expected_pending_retail";
}

const bookDiffers = (line: PendingAwareLine, binQty: string): boolean =>
  canonicalDecimal(line.expectedErpBook) !== canonicalDecimal(binQty);

/**
 * A book that differs from the expected one by exactly what a count already took in is not a new fault. Any other amount,
 * however close, is. A negative line is classed before the mapping, unit and snapshot checks, so they are asked again:
 * numbers that cannot be compared never explain each other.
 */
const bookReason = (line: PendingAwareLine, binQty: string): PendingAwareReason =>
  line.hasConfirmedMap &&
  !line.uomMismatch &&
  !line.snapshotStale &&
  line.expectedAfterCount !== null &&
  canonicalDecimal(line.expectedAfterCount) === canonicalDecimal(binQty)
    ? "pending_covered_by_count"
    : "erp_book_differs";

/**
 * The reasons of a classified line. ERPNext's book is judged from the quantities, not from the class, so the old
 * difference cannot hide a new fault; where the two cannot be compared, the class already says so.
 */
export function reasonsOf(line: PendingAwareLine, mismatchClass: PendingAwareClass): PendingAwareReason[] {
  const comparable = line.binQty !== undefined && !["unmapped_item", "uom_mismatch", "erp_snapshot_stale"].includes(mismatchClass);
  return [
    ...(comparable && bookDiffers(line, line.binQty) ? [bookReason(line, line.binQty)] : []),
    ...(line.unsettledSinceSwitch ? (["not_settled_since_switch"] as const) : []),
  ];
}
