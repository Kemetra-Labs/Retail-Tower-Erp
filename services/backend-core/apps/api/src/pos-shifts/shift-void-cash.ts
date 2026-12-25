/**
 * RTV-101 — the cash of voided sales in a shift's close (contract
 * `pos-shifts.openapi.yaml` 1.8.0-draft, `closeShift`, "Void cash"). Pure
 * rules: no database, no clock, exact decimals only.
 *
 * The till adds this cash to `cashRefundsTotal` and names it in two lists:
 *
 *   - `cashVoidPayouts`: the server confirmed the void, then the cash was paid.
 *     Checked against the void and its sale.
 *   - `cashVoidExceptions`: a manager attested that cash left without a
 *     confirmed void. Never refused for its content; kept for a manager to see.
 *
 * A payout claims its void only when it passes EVERY rule, whether or not the
 * cross-check is on: otherwise a till could take another till's void while the
 * check is off, and the honest close would be refused later.
 */
import { fitsCurrencyPrecision } from "../common/money/shift-money";
import { scaled } from "../common/money/shift-cash-arithmetic";
import type { CloseShiftFact } from "./shift-cash-up.dto";
import type { VoidCashSaleRow } from "./shift-refund-settlements.port";

/** What became of a payout line. Exceptions carry none. */
export type VoidPayoutOutcome =
  /** Every rule holds and the void is this shift's. */
  | "claimed"
  /** As `claimed`, but the sale came without its tenders, so the amount could only be bounded by its total. */
  | "claimed_tenders_unknown"
  /** A rule failed, or another close claimed the void first. Kept, never dropped. */
  | "unresolved";

/** What the server finds about a line when it is READ; a sale that arrives later changes it. */
export type VoidCashFinding =
  | "sale_unknown"
  | "void_missing"
  | "void_already_paid"
  | "other_terminal"
  | "currency_differs"
  | "amount_differs"
  | "tenders_unknown"
  | "approver_unverified"
  | "approval_reused";

export type CashVoidPayout = NonNullable<CloseShiftFact["cashVoidPayouts"]>[number];
type CashVoidException = NonNullable<CloseShiftFact["cashVoidExceptions"]>[number];

/** Both lists of a close that sent them. */
export interface VoidCash {
  readonly payouts: ReadonlyArray<CashVoidPayout>;
  readonly exceptions: ReadonlyArray<CashVoidException>;
}

/** The close's void cash, or null when the till is too old to say (never "no void cash"). */
export function voidCashOf(fact: CloseShiftFact): VoidCash | null {
  const { cashVoidPayouts, cashVoidExceptions } = fact;
  if (cashVoidPayouts === undefined || cashVoidExceptions === undefined) return null;
  return { payouts: cashVoidPayouts, exceptions: cashVoidExceptions };
}

/** True iff every amount fits the shift currency's minor unit (else 400, before anything is hashed). */
export function voidCashFitsCurrency(voids: VoidCash | null, currencyCode: string): boolean {
  if (voids === null) return true;
  return [...voids.payouts, ...voids.exceptions].every(({ amount }) => fitsCurrencyPrecision({ amount, currencyCode }));
}

/** The sum of every line, in 10⁻⁴ units: what the lists add to the close's cash refunds. */
export function voidCashTotal(voids: VoidCash): bigint {
  return [...voids.payouts, ...voids.exceptions].reduce((sum, line) => sum + scaled(line.amount), 0n);
}

/** The shift a line is checked against. */
export interface VoidCashShift {
  readonly deviceId: string;
  readonly currencyCode: string;
}

/** The rules the sale itself decides, for a payout and an exception alike. */
function saleFindings(sale: VoidCashSaleRow, line: { readonly amount: string }, shift: VoidCashShift): VoidCashFinding[] {
  const amount = scaled(line.amount);
  const fits = sale.tendersKnown ? amount === scaled(sale.cashTenderAmount) : amount <= scaled(sale.posTotal);
  const findings: VoidCashFinding[] = [];
  if (sale.deviceId !== shift.deviceId) findings.push("other_terminal");
  if (sale.currencyCode !== shift.currencyCode) findings.push("currency_differs");
  if (!fits) findings.push("amount_differs");
  if (!sale.tendersKnown) findings.push("tenders_unknown");
  return findings;
}

/**
 * What is wrong (or unknown) about a payout: `sale` is the voided sale its
 * `voidRef` resolves to in the close's own tenant and store, if any, and
 * `claimedElsewhere` whether another shift's close holds the void.
 */
export function payoutFindings(
  sale: VoidCashSaleRow | undefined,
  payout: { readonly amount: string; readonly claimedElsewhere: boolean },
  shift: VoidCashShift,
): VoidCashFinding[] {
  if (sale === undefined) return ["void_missing"];
  const findings = saleFindings(sale, payout, shift);
  return payout.claimedElsewhere ? ["void_already_paid", ...findings] : findings;
}

/**
 * What is wrong (or unknown) about an exception. `voidPaid` says whether any
 * shift's close claimed the sale's void: the cash may have left twice.
 */
export function exceptionFindings(
  sale: VoidCashSaleRow | undefined,
  exception: {
    readonly amount: string;
    readonly voidPaid: boolean;
    readonly approverVerified: boolean;
    readonly approvalReused: boolean;
  },
  shift: VoidCashShift,
): VoidCashFinding[] {
  const findings: VoidCashFinding[] = [];
  if (sale === undefined) findings.push("sale_unknown");
  else {
    if (sale.voidId === null) findings.push("void_missing");
    if (exception.voidPaid) findings.push("void_already_paid");
    findings.push(...saleFindings(sale, exception, shift));
  }
  if (!exception.approverVerified) findings.push("approver_unverified");
  if (exception.approvalReused) findings.push("approval_reused");
  return findings;
}

/** What the database knows about a close's payouts. */
export interface PayoutFacts {
  readonly sales: ReadonlyArray<VoidCashSaleRow>;
  /** The void ids another shift's close already claimed. */
  readonly claimed: ReadonlySet<string>;
}

/** The outcome of each payout, in order. Everything except an unknown tender must hold to claim. */
export function payoutOutcomes(
  payouts: ReadonlyArray<CashVoidPayout>,
  facts: PayoutFacts,
  shift: VoidCashShift,
): VoidPayoutOutcome[] {
  const byVoid = new Map(facts.sales.map((sale) => [sale.voidId, sale]));
  return payouts.map(({ voidRef, amount }) => {
    const findings = payoutFindings(byVoid.get(voidRef), { amount, claimedElsewhere: facts.claimed.has(voidRef) }, shift);
    if (findings.some((finding) => finding !== "tenders_unknown")) return "unresolved";
    return findings.length === 0 ? "claimed" : "claimed_tenders_unknown";
  });
}
