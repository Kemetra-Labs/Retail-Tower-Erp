import { isZeroQuantity } from "@/lib/reorderSuggestionsLogic";
/**
 * RTV-41: what a stock reconciliation result means, as pure rules. A class or reason this build does not know is kept as
 * it is (never hidden), and no quantity is added or subtracted here.
 */
import type { StockResultClass, StockRunResult } from "@/lib/stock-run-queries";

/** The classes of the contract, the differing ones first: the order of the filter. */
export const STOCK_RESULT_CLASSES: readonly StockResultClass[] = [
  "quantity_divergence",
  "tracking_mismatch",
  "negative_balance_flagged",
  "unmapped_item",
  "unmapped_store",
  "uom_mismatch",
  "dp2_only",
  "erpnext_only",
  "erp_snapshot_stale",
  "expected_pending_erp",
  "expected_pending_retail",
  "match",
];

/** The list opens on what differs; `all` in the URL shows every result. */
export const DEFAULT_RESULT_CLASS: StockResultClass = "quantity_divergence";

export function resultClassFilter(fromUrl: string | null): StockResultClass | "" {
  if (fromUrl === "all") return "";
  return STOCK_RESULT_CLASSES.find((c) => c === fromUrl) ?? DEFAULT_RESULT_CLASS;
}

export type ResultTone = "ok" | "warn" | "crit" | "info" | "unknown";

const TONES: Readonly<Record<string, ResultTone>> = {
  match: "info",
  quantity_divergence: "crit",
  tracking_mismatch: "crit",
  negative_balance_flagged: "crit",
  unmapped_item: "warn",
  unmapped_store: "warn",
  uom_mismatch: "warn",
  dp2_only: "warn",
  erpnext_only: "warn",
  erp_snapshot_stale: "info",
  expected_pending_erp: "info",
  expected_pending_retail: "info",
};

export const resultTone = (cls: string): ResultTone => TONES[cls] ?? "unknown";

const text = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

/** The reasons as served, plus the one a per-batch line never sends. */
function reasonsFrom(detail: Record<string, unknown>, mismatchClass: string): readonly string[] {
  const served = Array.isArray(detail.reasons)
    ? detail.reasons.filter((r): r is string => typeof r === "string")
    : [];
  // A per-batch line carries no reasons. Its `quantity_divergence` means only that ERPNext's book
  // is not the expected one (no switch difference or count applies to a batch identity).
  const batchBook = detail.grain === "tracking_identity" && mismatchClass === "quantity_divergence";
  return batchBook ? [...served, "erp_book_differs"] : served;
}

/** What a row shows from `detail`, a free object: anything missing or of another type reads as absent. */
export interface ResultDetail {
  /** Why the row is not in sync, as served. */
  reasons: readonly string[];
  /**
   * What ERPNext should hold, only where the run found it holding something else. Not beside an old difference
   * (the expected figure is then as unsure as the on hand), nor beside a count that accounts for the gap.
   */
  expected: string | null;
  itemRef: string | null;
  batchRef: string | null;
  unit: string | null;
  erpUnit: string | null;
  /** The old difference of a batch or serial product, which no count can settle yet. */
  untrackedSwitchDifference: boolean;
  /** A batch or serial line or difference, which a count cannot correct yet. */
  uncountable: boolean;
  /** ERPNext differs only by movements a count already took in: waiting, not a new fault. */
  coveredByCount: boolean;
}

export function resultDetail(
  result: Pick<StockRunResult, "detail" | "mismatchClass">,
): ResultDetail {
  const detail: Record<string, unknown> = result.detail ?? {};
  const reasons = reasonsFrom(detail, result.mismatchClass);
  const difference = text(detail.switch_difference);
  const unsettled = reasons.includes("not_settled_since_switch");
  const batchRef = text(detail.erpnext_batch_ref);
  const untrackedSwitchDifference =
    difference !== null && !isZeroQuantity(difference) && !unsettled;
  return {
    reasons,
    expected:
      reasons.includes("erp_book_differs") && !unsettled && !untrackedSwitchDifference
        ? text(detail.expected_erp_book)
        : null,
    itemRef: text(detail.erpnext_item_ref),
    batchRef,
    unit: text(detail.operational_unit),
    erpUnit: text(detail.erpnext_stock_uom) ?? text(detail.stock_uom),
    untrackedSwitchDifference,
    uncountable: untrackedSwitchDifference || batchRef !== null,
    // Only a `quantity_divergence` row: a negative balance keeps its own label.
    coveredByCount:
      result.mismatchClass === "quantity_divergence" &&
      reasons.length === 1 &&
      reasons[0] === "pending_covered_by_count",
  };
}
