/**
 * RT-17 slice 3 part 3 — the pure shift cash-up calculator (Jira RT-17
 * comment 10919, "Expected cash"; the POS computes it and is authoritative):
 *
 *   expected = opening float
 *            + Σ net cash tenders of this terminal's sales finalized in the window
 *            − Σ completed drawer refund payouts of this terminal in the window
 *              (whatever their method: `drawer`, `manual` or, RT-531, `no_drawer`
 *              — the cash left this till either way)
 *            + pay-ins − pay-outs
 *
 * Sources (read by `shift-cashup-sources.ts`):
 *   • a sale's frozen `tender_lines_summary_json` (008: the APPLIED tender
 *     lines only). Its net cash is every `cash` line's `amount_applied_minor`
 *     less its `change_due_minor` (RT-160 D-3: cash is net of change, as the
 *     sale capture sends it). Card and voucher lines (the closed set of
 *     `SALES_TENDER_TYPES`) are not drawer cash. A line of any other tender
 *     type — missing, misspelled, unknown — is unreadable: it is never read as
 *     zero cash. A sale with no tender lines (tender-unknown, RT-10 D8) adds
 *     no cash but is still a sale of the window (`saleCount`).
 *   • a refund: the server-confirmed `return_total_minor` the RT-15 payout paid
 *     from this drawer, and its server return reference (`return_ref`), which
 *     the close reports in `cashRefundReturnRefs`.
 *   • a void payout (RT-530, RT-1403 S2): the cash a void handed back out of the
 *     drawer, read from the PAYOUT RECORD (`sale_void_payouts`, migration 0069:
 *     the gated payout of a confirmed void, or a manager-attested exception),
 *     never from the void request. It is counted like a cash refund, in
 *     `cashRefundsTotalMinor` (the close's refund total), in the window the
 *     payout was PAID, whatever shift sold the sale; it names no return, so it
 *     adds no `cashRefundReturnRefs` entry. RTV-101: the close names it in its own
 *     lists instead, so Backend-Core can check the refund total: a gated payout in
 *     `cashVoidPayouts` (by the server's void id), an exception in
 *     `cashVoidExceptions` (by the sale's external id).
 *
 * A source that cannot be read faithfully is refused (`ShiftCashupSourceError`)
 * rather than guessed: an unreadable tender summary, a refund or void payout
 * amount that is not a safe non-negative integer, or one in another currency
 * than the shift's (Backend-Core would refuse it 422 `currency_mismatch`). Totals are
 * summed in `bigint` and must stay within the currency's maximum shift amount
 * (`maxShiftAmountMinor`: safe integers, held to 15 integer digits).
 *
 * The expected cash may come out negative (refunds above the drawer's cash);
 * the close builder refuses such a close (`invalid_amount`), and the pay-out
 * guard then refuses every pay-out. Integer minor units only, never a float.
 */
import type { SalesTenderType } from '../../shared/sales/types.js';
import { deriveExternalId } from '../sales-sync/capture-payload.js';
import { maxShiftAmountMinor } from './shift-amount-bound.js';
import type {
  CashVoidExceptionLine,
  CashVoidExceptionReason,
  CashVoidPayoutLine,
} from './shift-wire.js';

export type ShiftCashupSourceReason =
  | 'unreadable_sale_tenders'
  | 'invalid_refund'
  | 'refund_currency_mismatch'
  | 'invalid_void_payout'
  | 'void_payout_currency_mismatch'
  | 'total_out_of_range';

/** A cash-up source the POS refuses to compute from. Names the reason only (P7). */
export class ShiftCashupSourceError extends Error {
  readonly reason: ShiftCashupSourceReason;

  constructor(reason: ShiftCashupSourceReason) {
    super(`shift cash-up source refused: ${reason}`);
    this.name = 'ShiftCashupSourceError';
    this.reason = reason;
  }
}

/** A sale finalized on this terminal inside the window. */
export interface CashupSale {
  tenderLinesSummaryJson: string;
}

/** A refund paid out from this terminal's drawer inside the window. */
export interface CashupRefund {
  returnRef: string;
  amountMinor: number;
  currencyCode: string;
}

/** RT-1403 S2: the cash a void paid out of this terminal's drawer inside the window. */
export interface CashupVoidPayout {
  amountMinor: number;
  currencyCode: string;
  kind: 'payout' | 'exception';
  /** Backend-Core's void id; null until the void is confirmed. */
  voidRef: string | null;
  /** What the sale's external id is derived from (`deriveExternalId`). */
  saleHandoffActionId: string | null;
  /** The mismatch flag of an exception; null when it carries none. */
  mismatchReason: Exclude<CashVoidExceptionReason, 'none'> | null;
  paidAt: string;
  /** The exception's approval; null on a payout. */
  approvalId: string | null;
  approverUserId: string | null;
  requesterUserId: string | null;
}

export interface CashupInput {
  /** The shift's currency. */
  currencyCode: string;
  openingFloatMinor: number;
  payInTotalMinor: number;
  payOutTotalMinor: number;
  sales: readonly CashupSale[];
  refunds: readonly CashupRefund[];
  /** RT-1403 S2: the void payouts paid in the window (each counted once, as a cash refund). */
  voids?: readonly CashupVoidPayout[];
}

/** The computed cash-up of a window (the close adds the counted cash). */
export interface Cashup {
  cashSalesTotalMinor: number;
  cashRefundsTotalMinor: number;
  /** May be negative; see the module header. */
  expectedCashMinor: number;
  saleCount: number;
  cashRefundReturnRefs: string[];
  /** RTV-101: the void cash inside `cashRefundsTotalMinor`, named line by line. */
  cashVoidPayouts: CashVoidPayoutLine[];
  cashVoidExceptions: CashVoidExceptionLine[];
}

interface TenderLine {
  tender_type?: unknown;
  amount_applied_minor?: unknown;
  change_due_minor?: unknown;
}

function isSafeNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function unreadable(): never {
  throw new ShiftCashupSourceError('unreadable_sale_tenders');
}

function tenderLineOf(value: unknown): TenderLine {
  return typeof value === 'object' && value !== null ? value : unreadable();
}

/** A tender line's amount: a safe non-negative integer, else unreadable. */
function amountOf(value: unknown): number {
  return isSafeNonNegative(value) ? value : unreadable();
}

/** A cash line's drawer cash: the amount handed over less the change given back. */
function netCash(line: TenderLine): bigint {
  const applied = amountOf(line.amount_applied_minor);
  const change = amountOf(line.change_due_minor ?? 0);
  return change > applied ? unreadable() : BigInt(applied) - BigInt(change);
}

const NOT_DRAWER_CASH = (): bigint => 0n;

/** The drawer cash of a line, by tender type: only the closed set of 008 is readable. */
const DRAWER_CASH: Readonly<Record<SalesTenderType, (line: TenderLine) => bigint>> = {
  cash: netCash,
  external_card_terminal: NOT_DRAWER_CASH,
  internal_voucher: NOT_DRAWER_CASH,
};

function isKnownTenderType(value: unknown): value is SalesTenderType {
  return typeof value === 'string' && Object.hasOwn(DRAWER_CASH, value);
}

function parseLines(json: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    unreadable();
  }
  return Array.isArray(parsed) ? parsed : unreadable();
}

/** The net drawer cash of one tender line (0 for a card or voucher line). */
function netCashOf(value: unknown): bigint {
  const line = tenderLineOf(value);
  const type = line.tender_type;
  return isKnownTenderType(type) ? DRAWER_CASH[type](line) : unreadable();
}

function saleCash(sale: CashupSale): bigint {
  return parseLines(sale.tenderLinesSummaryJson).reduce<bigint>(
    (sum, line) => sum + netCashOf(line),
    0n,
  );
}

/**
 * RT-530: the net drawer cash of ONE sale's frozen tender summary (a void of
 * that sale takes it back out of the drawer). Refused like any unreadable
 * source: throws `ShiftCashupSourceError`.
 */
export function saleNetCashMinor(tenderLinesSummaryJson: string): number {
  const cash = saleCash({ tenderLinesSummaryJson });
  if (cash > BigInt(Number.MAX_SAFE_INTEGER))
    throw new ShiftCashupSourceError('total_out_of_range');
  return Number(cash);
}

function refundAmount(refund: CashupRefund, currencyCode: string): bigint {
  if (!isSafeNonNegative(refund.amountMinor)) {
    throw new ShiftCashupSourceError('invalid_refund');
  }
  if (refund.currencyCode !== currencyCode) {
    throw new ShiftCashupSourceError('refund_currency_mismatch');
  }
  return BigInt(refund.amountMinor);
}

/** A void payout's cash: a safe non-negative integer in the shift's currency (else its own reasons). */
function voidPayoutAmount(payout: CashupVoidPayout, currencyCode: string): bigint {
  if (!isSafeNonNegative(payout.amountMinor)) {
    throw new ShiftCashupSourceError('invalid_void_payout');
  }
  if (payout.currencyCode !== currencyCode) {
    throw new ShiftCashupSourceError('void_payout_currency_mismatch');
  }
  return BigInt(payout.amountMinor);
}

/** A field a payout record always carries (its schema requires it); else the record is unreadable. */
function recorded(value: string | null): string {
  if (value === null) throw new ShiftCashupSourceError('invalid_void_payout');
  return value;
}

/** RTV-101: the two lists of the close. A record of no cash names nothing. */
function voidCashLines(
  voids: readonly CashupVoidPayout[],
): Pick<Cashup, 'cashVoidPayouts' | 'cashVoidExceptions'> {
  const paid = voids.filter((line) => line.amountMinor > 0);
  return {
    cashVoidPayouts: paid
      .filter((line) => line.kind === 'payout')
      .map((line) => ({ voidRef: recorded(line.voidRef), amountMinor: line.amountMinor })),
    cashVoidExceptions: paid
      .filter((line) => line.kind === 'exception')
      .map((line) => ({
        saleExternalId: deriveExternalId({
          envelope_handoff_action_id: recorded(line.saleHandoffActionId),
        }),
        amountMinor: line.amountMinor,
        reason: line.mismatchReason ?? 'none',
        paidAt: line.paidAt,
        approvalId: recorded(line.approvalId),
        approvedByUserId: recorded(line.approverUserId),
        requestedByUserId: recorded(line.requesterUserId),
      })),
  };
}

/**
 * A bigint total as a number; any total beyond ±`max` (the currency's
 * `maxShiftAmountMinor`: the safe-integer range, held to 15 integer digits)
 * is refused. The bound is checked on the exact bigint, before converting.
 */
function within(max: number, total: bigint): number {
  const bound = BigInt(max);
  if (total > bound || total < -bound) {
    throw new ShiftCashupSourceError('total_out_of_range');
  }
  return Number(total);
}

/** The cash-up of one window. Pure; see the module header. */
export function computeCashup(input: CashupInput): Cashup {
  const cashSales = input.sales.reduce<bigint>((sum, sale) => sum + saleCash(sale), 0n);
  const returnedCash = input.refunds.reduce<bigint>(
    (sum, refund) => sum + refundAmount(refund, input.currencyCode),
    0n,
  );
  const voids = input.voids ?? [];
  const voidedCash = voids.reduce<bigint>(
    (sum, payout) => sum + voidPayoutAmount(payout, input.currencyCode),
    0n,
  );
  const cashRefunds = returnedCash + voidedCash;
  const expected =
    BigInt(input.openingFloatMinor) +
    cashSales -
    cashRefunds +
    BigInt(input.payInTotalMinor) -
    BigInt(input.payOutTotalMinor);
  const max = maxShiftAmountMinor(input.currencyCode);
  return {
    cashSalesTotalMinor: within(max, cashSales),
    cashRefundsTotalMinor: within(max, cashRefunds),
    expectedCashMinor: within(max, expected),
    saleCount: input.sales.length,
    cashRefundReturnRefs: input.refunds.map((refund) => refund.returnRef),
    ...voidCashLines(voids),
  };
}
