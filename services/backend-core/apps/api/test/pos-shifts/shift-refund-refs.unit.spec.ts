/**
 * RT-17 slice 2b-2 — the closeShift refund-ref rule (RT-17 comment 10929,
 * P3-6; `pos-shifts.openapi.yaml` 1.1.0-draft, "Refund references"):
 * every ref must be a cash-refunded return of the caller's tenant and store
 * (the repository returns only those) not claimed by any shift's close, else
 * the one non-disclosing `refund_ref_invalid`; a valid ref refunded in
 * another currency is `currency_mismatch`. Invalid wins over mismatch.
 *
 * RT-1624 (RT-1545 F-3, Option B "Clean-Slate Strict Cutover"): the refund
 * cross-check. Every claimed non-zero `recordReturn` return must be fully
 * settled in this shift (else `refund_ref_unsettled`, no legacy exemption);
 * a credit-sale return counts at its cash tenders, a zero-total return at 0;
 * `cashRefundsTotal` must equal the sum in exact decimal (else
 * `cash_refunds_total_mismatch`). Unsettled outranks mismatch.
 */
import type { RefundRefRow } from "../../src/pos-shifts/shift-cash-up.repository";
import type { RefundSettlementRow } from "../../src/pos-shifts/shift-refund-settlements.port";
import {
  isShiftRefundCrossCheckEnabled,
  refundRefFailure,
  refundSettlementFailure,
} from "../../src/pos-shifts/shift-refund-refs";

const R1 = "0e170000-0000-4000-8000-0000000aee01";
const R2 = "0e170000-0000-4000-8000-0000000aee02";
const OTHER_SHIFT = "0e170000-0000-4000-8000-0000000a1001";

const row = (returnId: string, overrides: Partial<RefundRefRow> = {}): RefundRefRow => ({
  returnId,
  currencyCode: "EGP",
  hasCashRefund: true,
  claimedByShiftId: null,
  ...overrides,
});

/** The rows the repository found for `refs` (on an EGP shift). */
interface RefCase {
  readonly rows: RefundRefRow[];
  readonly refs: string[];
}

const failureOf = (c: RefCase) => refundRefFailure(c.rows, { refs: c.refs, currencyCode: "EGP" });

describe("refundRefFailure", () => {
  it.each<[string, RefCase, string | null]>([
    ["no refs", { rows: [], refs: [] }, null],
    ["two cash-refunded, unclaimed refs", { rows: [row(R1), row(R2)], refs: [R1, R2] }, null],
    ["an unknown or foreign ref (absent)", { rows: [row(R1)], refs: [R1, R2] }, "refund_ref_invalid"],
    ["a ref without a cash refund", { rows: [row(R1, { hasCashRefund: false })], refs: [R1] }, "refund_ref_invalid"],
    ["a ref claimed by another shift", { rows: [row(R1, { claimedByShiftId: OTHER_SHIFT })], refs: [R1] }, "refund_ref_invalid"],
    ["a ref refunded in USD", { rows: [row(R1, { currencyCode: "USD" })], refs: [R1] }, "currency_mismatch"],
    ["an invalid ref and a USD ref", { rows: [row(R1, { currencyCode: "USD" })], refs: [R1, R2] }, "refund_ref_invalid"],
    ["an invalid USD ref", { rows: [row(R1, { currencyCode: "USD", hasCashRefund: false })], refs: [R1] }, "refund_ref_invalid"],
  ])("%s → %s", (_label, c, failure) => {
    expect(failureOf(c)).toBe(failure);
  });
});

const R3 = "0e170000-0000-4000-8000-0000000aee03";

const settlement = (returnId: string, overrides: Partial<RefundSettlementRow> = {}): RefundSettlementRow => ({
  returnId,
  creditSale: false,
  zeroTotal: false,
  settledInShift: true,
  settledAmount: "25.0000",
  cashTenderAmount: "25.0000",
  ...overrides,
});

interface SettlementCase {
  readonly rows: RefundSettlementRow[];
  readonly refs: string[];
  readonly total: string;
  readonly voidCash?: { readonly payoutsValid: boolean; readonly total: bigint };
}

const settlementFailureOf = (c: SettlementCase) =>
  refundSettlementFailure(c.rows, { refs: c.refs, cashRefundsTotal: c.total, voidCash: c.voidCash ?? null });

describe("refundSettlementFailure (RT-1624)", () => {
  it.each<[string, SettlementCase, string | null]>([
    ["no refs and a zero total", { rows: [], refs: [], total: "0.00" }, null],
    ["no refs and a non-zero total", { rows: [], refs: [], total: "0.01" }, "cash_refunds_total_mismatch"],
    ["one settled return, total equal", { rows: [settlement(R1)], refs: [R1], total: "25.00" }, null],
    ["the total spelled differently (exact decimal)", { rows: [settlement(R1)], refs: [R1], total: "25" }, null],
    ["two settled returns summed", { rows: [settlement(R1), settlement(R2, { settledAmount: "50.5000" })], refs: [R1, R2], total: "75.50" }, null],
    ["a total one minor unit off", { rows: [settlement(R1)], refs: [R1], total: "25.01" }, "cash_refunds_total_mismatch"],
    ["a return not settled in this shift", { rows: [settlement(R1, { settledInShift: false, settledAmount: "0.0000" })], refs: [R1], total: "0.00" }, "refund_ref_unsettled"],
    ["a partly settled return", { rows: [settlement(R1, { settledInShift: false, settledAmount: "10.0000" })], refs: [R1], total: "10.00" }, "refund_ref_unsettled"],
    ["a ref with no settlement row (fail closed)", { rows: [], refs: [R1], total: "0.00" }, "refund_ref_unsettled"],
    ["unsettled outranks a mismatch", { rows: [settlement(R1), settlement(R2, { settledInShift: false })], refs: [R1, R2], total: "999.00" }, "refund_ref_unsettled"],
    ["a credit-sale return: exempt, counts its cash tenders", { rows: [settlement(R1, { creditSale: true, settledInShift: false, settledAmount: "0.0000", cashTenderAmount: "40.0000" })], refs: [R1], total: "40.00" }, null],
    ["a credit-sale return counted at its executions instead", { rows: [settlement(R1, { creditSale: true, settledAmount: "25.0000", cashTenderAmount: "40.0000" })], refs: [R1], total: "25.00" }, "cash_refunds_total_mismatch"],
    ["a zero-total return: exempt, counts 0", { rows: [settlement(R1, { zeroTotal: true, settledInShift: true, settledAmount: "0.0000", cashTenderAmount: "0.0000" })], refs: [R1], total: "0.00" }, null],
    ["a zero-total return never adds its tenders", { rows: [settlement(R1, { zeroTotal: true, cashTenderAmount: "5.0000" })], refs: [R1], total: "5.00" }, "cash_refunds_total_mismatch"],
    ["settled + credit-sale + zero-total", {
      rows: [
        settlement(R1, { settledAmount: "25.1234" }),
        settlement(R2, { creditSale: true, settledInShift: false, settledAmount: "0.0000", cashTenderAmount: "0.8766" }),
        settlement(R3, { zeroTotal: true, settledAmount: "0.0000" }),
      ],
      refs: [R1, R2, R3],
      total: "26.0000",
    }, null],
    ["RTV-101: void cash is part of the total", { rows: [settlement(R1)], refs: [R1], total: "75.00", voidCash: { payoutsValid: true, total: 500_000n } }, null],
    ["RTV-101: void cash the total leaves out", { rows: [settlement(R1)], refs: [R1], total: "25.00", voidCash: { payoutsValid: true, total: 500_000n } }, "cash_refunds_total_mismatch"],
    ["RTV-101: an invalid payout outranks a mismatch", { rows: [], refs: [], total: "1.00", voidCash: { payoutsValid: false, total: 0n } }, "void_payout_invalid"],
    ["RTV-101: an unsettled return outranks an invalid payout", { rows: [], refs: [R1], total: "0.00", voidCash: { payoutsValid: false, total: 0n } }, "refund_ref_unsettled"],
    ["a ref listed twice counts once", { rows: [settlement(R1)], refs: [R1, R1], total: "25.00" }, null],
  ])("%s → %s", (_label, c, failure) => {
    expect(settlementFailureOf(c)).toBe(failure);
  });

  it("never loses precision past a JS number (exact BigInt arithmetic)", () => {
    const big = settlement(R1, { settledAmount: "999999999999999.9999" });
    expect(refundSettlementFailure([big], { refs: [R1], cashRefundsTotal: "999999999999999.9999", voidCash: null })).toBeNull();
    expect(refundSettlementFailure([big], { refs: [R1], cashRefundsTotal: "999999999999999.9998", voidCash: null })).toBe(
      "cash_refunds_total_mismatch",
    );
  });
});

describe("isShiftRefundCrossCheckEnabled (RT-1624)", () => {
  const FLAG = "POS_SHIFT_REFUND_CROSSCHECK_ENABLED";
  const saved = process.env[FLAG];
  afterEach(() => {
    if (saved === undefined) delete process.env[FLAG];
    else process.env[FLAG] = saved;
  });

  it("is off when unset", () => {
    delete process.env[FLAG];
    expect(isShiftRefundCrossCheckEnabled()).toBe(false);
  });

  it.each<[string, boolean]>([
    ["true", true],
    [" YES ", true],
    ["1", true],
    ["false", false],
    ["0", false],
    ["", false],
    ["enabled", false],
  ])("%p → %p, read per call", (value, on) => {
    process.env[FLAG] = value;
    expect(isShiftRefundCrossCheckEnabled()).toBe(on);
  });
});
