/**
 * RTV-101 — the pure void cash rules (`shift-void-cash.ts`): what a payout may
 * claim, what the server finds about a line when it is read, and the total.
 */
import type { VoidCashSaleRow } from "../../src/pos-shifts";
import {
  exceptionFindings,
  payoutFindings,
  payoutOutcomes,
  voidCashFitsCurrency,
  voidCashTotal,
} from "../../src/pos-shifts/shift-void-cash";

const VOID = "0a000000-0000-4000-8000-000000000101";
const SHIFT = { deviceId: "0a000000-0000-4000-8000-0000000001d1", currencyCode: "EGP" };

const sale = (over: Partial<VoidCashSaleRow> = {}): VoidCashSaleRow => ({
  saleId: "0a000000-0000-4000-8000-0000000001a1",
  externalId: "pos-pulse:1",
  deviceId: SHIFT.deviceId,
  currencyCode: "EGP",
  posTotal: "80.0000",
  tendersKnown: true,
  cashTenderAmount: "50.0000",
  voidId: VOID,
  ...over,
});
const NO_TENDERS = { tendersKnown: false, cashTenderAmount: "0.0000" };

describe("payoutFindings and payoutOutcomes", () => {
  it.each<[string, VoidCashSaleRow | undefined, { amount: string; claimedElsewhere: boolean }, string[], string]>([
    ["the cash of its sale", sale(), { amount: "50", claimedElsewhere: false }, [], "claimed"],
    ["the total of a sale paid partly by card", sale(), { amount: "80.00", claimedElsewhere: false }, ["amount_differs"], "unresolved"],
    ["a sale without tenders, at its total", sale(NO_TENDERS), { amount: "80.00", claimedElsewhere: false }, ["tenders_unknown"], "claimed_tenders_unknown"],
    ["a sale without tenders, above its total", sale(NO_TENDERS), { amount: "80.01", claimedElsewhere: false }, ["amount_differs", "tenders_unknown"], "unresolved"],
    ["another terminal", sale({ deviceId: VOID }), { amount: "50.00", claimedElsewhere: false }, ["other_terminal"], "unresolved"],
    ["a sale with no recorded terminal", sale({ deviceId: null }), { amount: "50.00", claimedElsewhere: false }, ["other_terminal"], "unresolved"],
    ["another currency", sale({ currencyCode: "USD" }), { amount: "50.00", claimedElsewhere: false }, ["currency_differs"], "unresolved"],
    ["a claimed void", sale(), { amount: "50.00", claimedElsewhere: true }, ["void_already_paid"], "unresolved"],
    ["no such void", undefined, { amount: "50.00", claimedElsewhere: false }, ["void_missing"], "unresolved"],
  ])("%s", (_label, row, payout, findings, outcome) => {
    expect(payoutFindings(row, payout, SHIFT)).toEqual(findings);
    const facts = { sales: row === undefined ? [] : [row], claimed: new Set(payout.claimedElsewhere ? [VOID] : []) };
    expect(payoutOutcomes([{ voidRef: VOID, amount: payout.amount }], facts, SHIFT)).toEqual([outcome]);
  });
});

describe("exceptionFindings", () => {
  const FACTS = { amount: "50.00", voidPaid: false, approverVerified: true, approvalReused: false };
  it.each([
    ["a sale still standing", sale({ voidId: null }), FACTS, ["void_missing"]],
    ["a void that was accepted after all", sale(), FACTS, []],
    ["a void a close already paid", sale(), { ...FACTS, voidPaid: true }, ["void_already_paid"]],
    ["a sale not on the server", undefined, FACTS, ["sale_unknown"]],
    ["an approver who is no manager, an approval used twice", undefined, { ...FACTS, approverVerified: false, approvalReused: true }, ["sale_unknown", "approver_unverified", "approval_reused"]],
  ])("%s", (_label, row, facts, findings) => {
    expect(exceptionFindings(row, facts, SHIFT)).toEqual(findings);
  });
});

describe("amounts", () => {
  const exception = {
    saleExternalId: "x",
    amount: "0.2",
    reason: "none" as const,
    paidAt: "2026-10-05T15:00:00Z",
    approvalId: VOID,
    approvedByUserId: VOID,
    requestedByUserId: VOID,
  };

  it("sums both lists exactly", () => {
    expect(voidCashTotal({ payouts: [{ voidRef: VOID, amount: "0.1" }], exceptions: [exception] })).toBe(3000n);
  });

  it("checks both lists against the currency; an old till's close has none to check", () => {
    expect(voidCashFitsCurrency(null, "EGP")).toBe(true);
    expect(voidCashFitsCurrency({ payouts: [], exceptions: [exception] }, "EGP")).toBe(true);
    expect(voidCashFitsCurrency({ payouts: [], exceptions: [exception] }, "JPY")).toBe(false);
    expect(voidCashFitsCurrency({ payouts: [{ voidRef: VOID, amount: "1.001" }], exceptions: [] }, "EGP")).toBe(false);
  });
});
