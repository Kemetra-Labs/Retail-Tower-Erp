/**
 * The closeShift refund-ref rule (RT-17 slice 2b-2; RT-17 comment 10929,
 * P3-6; contract `pos-shifts.openapi.yaml` 1.1.0-draft, "Refund
 * references").
 *
 * `rows` are what `ShiftCashUpRepository.readRefundRefs` found for the refs
 * in the caller's tenant and store: an unknown, foreign or other-store ref is
 * simply absent. Each ref must be present, carry a cash refund tender and be
 * unclaimed (by ANY shift's close, of this device or another), else the one
 * non-disclosing 422 `refund_ref_invalid`: the answer never says which case,
 * and never names the claiming shift. Only then is a ref refunded in a
 * currency other than the shift's a 422 `currency_mismatch` (an invalid ref
 * never reveals its currency).
 */
import { isEnvFlagOn } from "../common/env-flag";
import { scaled } from "../common/money/shift-cash-arithmetic";
import type { RefundRefRow } from "./shift-cash-up.repository";
import type { RefundSettlementRow } from "./shift-refund-settlements.port";

export type RefundRefFailure = "refund_ref_invalid" | "currency_mismatch";

/** The refs a close claims and the currency of the shift it closes. */
export interface RefundClaim {
  readonly refs: ReadonlyArray<string>;
  readonly currencyCode: string;
}

function claimable(row: RefundRefRow | undefined): row is RefundRefRow {
  return row !== undefined && row.hasCashRefund && row.claimedByShiftId === null;
}

/** The refusal for a close's refund refs, or null when every ref is claimable. */
export function refundRefFailure(
  rows: ReadonlyArray<RefundRefRow>,
  claim: RefundClaim,
): RefundRefFailure | null {
  const byId = new Map(rows.map((row) => [row.returnId, row]));
  const resolved = claim.refs.map((ref) => byId.get(ref));
  if (!resolved.every(claimable)) return "refund_ref_invalid";
  return resolved.every((row) => row.currencyCode === claim.currencyCode) ? null : "currency_mismatch";
}

/**
 * RT-1624 (RT-1545 F-3, Option B "Clean-Slate Strict Cutover", owner
 * 2026-11-28): the refund cross-check on close (contract `closeShift`,
 * "Refund cross-check", R-9). Off by default and read per request; turn it on
 * only once the POS F-5 close ordering (RT-1623) is on every till. Off, the
 * close behaves exactly as before F-3. Accepts "1", "true" or "yes".
 */
export function isShiftRefundCrossCheckEnabled(): boolean {
  return isEnvFlagOn("POS_SHIFT_REFUND_CROSSCHECK_ENABLED");
}

export type RefundSettlementFailure = "refund_ref_unsettled" | "void_payout_invalid" | "cash_refunds_total_mismatch";

/** The refs a close claims (already past `refundRefFailure`) and its stated cash refunds total. */
export interface RefundSettlementClaim {
  readonly refs: ReadonlyArray<string>;
  /** Exact-decimal string, as sent. */
  readonly cashRefundsTotal: string;
  /** RTV-101: the close's void cash; null from a till too old to report it. */
  readonly voidCash: { readonly payoutsValid: boolean; readonly total: bigint } | null;
}

/**
 * What one claimed return adds to the close's cash refunds, in 10⁻⁴ units,
 * or null when it is a non-zero `recordReturn` return not fully settled in
 * this shift (no legacy or pre-allocation exemption: Option B). A credit-sale
 * return is outside RT-490 and counts at its cash refund tenders; a zero-total
 * return owes nothing.
 */
function contribution(row: RefundSettlementRow | undefined): bigint | null {
  if (row === undefined) return null;
  if (row.creditSale) return scaled(row.cashTenderAmount);
  if (row.zeroTotal) return 0n;
  return row.settledInShift ? scaled(row.settledAmount) : null;
}

/**
 * The refusal for a close's refund settlement, or null when it holds. Every
 * claimed return is checked for settlement before the total is compared, so
 * `refund_ref_unsettled` always outranks `cash_refunds_total_mismatch`
 * (contract order); an invalid void payout (RTV-101) comes between the two,
 * and the void cash is part of the total. Each return counts once, whatever the refs list says.
 * Exact decimal throughout (scaled BigInt), never a JS number.
 */
export function refundSettlementFailure(
  rows: ReadonlyArray<RefundSettlementRow>,
  claim: RefundSettlementClaim,
): RefundSettlementFailure | null {
  const byId = new Map(rows.map((row) => [row.returnId, row]));
  let total = 0n;
  for (const ref of new Set(claim.refs)) {
    const amount = contribution(byId.get(ref));
    if (amount === null) return "refund_ref_unsettled";
    total += amount;
  }
  if (claim.voidCash?.payoutsValid === false) return "void_payout_invalid";
  total += claim.voidCash?.total ?? 0n;
  return total === scaled(claim.cashRefundsTotal) ? null : "cash_refunds_total_mismatch";
}
