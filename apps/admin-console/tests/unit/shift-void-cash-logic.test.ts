import { ar } from "@/i18n/messages/ar";
import { en } from "@/i18n/messages/en";
import { voidFindingKeys, voidKindKey, voidReasonKey } from "@/shift-closes/voidCashLogic";
import { describe, expect, test } from "vitest";

/** RTV-101: every code the server sends has its own words; a wrong pairing misleads a manager. */
type Line = Parameters<typeof voidFindingKeys>[0];
const line = (outcome: string | null, ...findings: string[]) =>
  wordsOf("exception", outcome, findings);
const wordsOf = (kind: string, outcome: string | null, findings: string[]) =>
  voidFindingKeys({ kind, outcome, findings } as unknown as Line).map((key) => en[key]);

describe("the words for each code", () => {
  test.each([
    ["payout", "Paid against a void"],
    ["exception", "Manager approval, not confirmed"],
    ["later_kind", "Unknown kind"],
  ])("kind %s", (code, words) => expect(en[voidKindKey(code)]).toBe(words));

  test.each([
    ["void_refused", "The server refused the void"],
    ["void_unconfirmed", "The void was not confirmed"],
    ["payout_window_closed", "The time to pay after confirmation ended"],
    ["none", "No reason given"],
    ["later_reason", "Unknown reason"],
  ])("reason %s", (code, words) => expect(en[voidReasonKey(code)]).toBe(words));

  test.each([
    ["sale_unknown", "The sale is not in this store"],
    ["void_missing", "The sale is not voided on the server"],
    ["void_already_paid", en["shift.voidCash.finding.void_already_paid"]],
    ["other_terminal", "The sale is from another POS terminal"],
    ["currency_differs", "The sale is in another currency"],
    ["amount_differs", "The amount does not match the sale"],
    ["tenders_unknown", "The sale arrived without its payment methods, so its cash is unknown"],
    ["approver_unverified", "The approver is not an active manager of the store now"],
    ["approval_reused", "The same approval was used more than once"],
    ["later_finding", "Unknown finding"],
  ])("finding %s", (code, words) => expect(line("claimed", code)).toEqual([words]));

  test("no two known findings share their words, in either language", () => {
    const keys = Object.keys(en).filter((key) => key.startsWith("shift.voidCash.finding."));
    for (const catalog of [en, ar]) {
      expect(new Set(keys.map((key) => catalog[key as keyof typeof en])).size).toBe(keys.length);
    }
  });
});

describe("what a line says", () => {
  const NOTHING = "Nothing to report";
  const REFUSED = "Not accepted when the close was recorded";

  test.each(["claimed", "claimed_tenders_unknown", null])("outcome %s, no finding", (outcome) =>
    expect(line(outcome)).toEqual([NOTHING]),
  );

  test("a payout that was not accepted always says so, beside what is wrong now", () => {
    expect(line("unresolved")).toEqual([REFUSED]);
    expect(line("unresolved", "other_terminal")).toEqual([
      REFUSED,
      "The sale is from another POS terminal",
    ]);
  });

  test("a payout's missing void is said of the void, not of a sale the server did not find", () => {
    expect(wordsOf("payout", "unresolved", ["void_missing"])).toEqual([
      REFUSED,
      "The server has no such void in this store",
    ]);
  });

  test("codes this build does not know are never read as nothing to report, and are said once", () => {
    expect(line("later_outcome")).toEqual(["Unknown finding"]);
    expect(line("claimed", "later_a", "later_b")).toEqual(["Unknown finding"]);
  });
});
