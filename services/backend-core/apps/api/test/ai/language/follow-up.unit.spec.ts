/**
 * RTV-114: a bare follow-up is a period and joining words, nothing else. A text that asks something of
 * its own must never read as one: the caller would repeat its earlier question and answer the wrong one.
 */
import { readFollowUp } from "../../../src/ai/language/follow-up";
import { NAMED_PERIODS } from "../../../src/ai/language/period-words";
import { matchRequest } from "../../../src/ai/manager-sales/msx.matcher";
import { matchShiftRequest } from "../../../src/ai/manager-shift/msh.matcher";

const FOLLOW_UPS: readonly [string, (typeof NAMED_PERIODS)[number]][] = [
  ["and yesterday?", "yesterday"],
  ["Yesterday", "yesterday"],
  ["what about last week?", "last_week"],
  ["how about this month", "this_month"],
  ["and the same for last month please", "last_month"],
  ["and the day before yesterday?", "day_before_yesterday"],
  ["ok today then", "today"],
  ["وامبارح؟", "yesterday"],
  ["إمبارح", "yesterday"],
  ["طب والنهارده؟", "today"],
  ["وأول امبارح؟", "day_before_yesterday"],
  ["طب والأسبوع اللي فات؟", "last_week"],
  ["والشهر ده؟", "this_month"],
  ["وماذا عن أمس؟", "yesterday"],
  ["وبالنسبة لليوم؟", "today"],
  ["وهالأسبوع؟", "this_week"],
  ["نفس السؤال الشهر الماضي", "last_month"],
  ["tab w embare7?", "yesterday"],
  ["wembare7?", "yesterday"],
  ["wel esbo3 elly fat?", "last_week"],
  ["tayeb el shahr da", "this_month"],
  ["w awel embare7?", "day_before_yesterday"],
];

const NOT_FOLLOW_UPS: readonly string[] = [
  "",
  "?",
  "and",
  "و",
  "tell me a joke",
  "what did the cashier do yesterday?",
  "who worked last week",
  "أحمد عمل ايه امبارح؟",
  "الموظفين امبارح",
  "today and yesterday",
  "امبارح والنهارده",
  "last week and last month",
  "yesterday in Maadi",
  "وامبارح في المعادي؟",
  "last friday",
  "the last 3 days",
  "yesterday yesterday",
];

describe("readFollowUp", () => {
  it.each(FOLLOW_UPS)("%s", (text, period) => {
    expect(readFollowUp(text)).toEqual({ period });
  });

  it.each(NOT_FOLLOW_UPS)("not a follow-up: %s", (text) => {
    expect(readFollowUp(text)).toBeNull();
  });

  it("no question is no follow-up", () => {
    expect(readFollowUp(undefined)).toBeNull();
  });

  it("holds only the closed period, never the text", () => {
    expect(Object.keys(readFollowUp("and yesterday?")!)).toEqual(["period"]);
  });

  it("every follow-up above is one that Sales and Shifts could not read", () => {
    for (const [question] of FOLLOW_UPS) {
      expect([question, matchRequest({ question, storeCount: 0, from: "2026-12-24", to: "2026-12-24" })]).toEqual([question, { kind: "refusal", code: "unsupported_question" }]);
      expect([question, matchShiftRequest({ question, callerRole: "owner", openShiftsAllowed: true, storeIds: [], dateRef: "today" })]).toEqual([question, { kind: "refusal", code: "unsupported_question" }]);
    }
  });

  it("known gap: the matcher's own comparison words are answered as a comparison", () => {
    expect(matchRequest({ question: "وعن الأسبوع اللي فات؟", storeCount: 0, from: "2026-12-24", to: "2026-12-24" })).toMatchObject({ kind: "template", templateId: "T-06" });
  });
});
