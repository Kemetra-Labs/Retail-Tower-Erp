/**
 * RT-1696 — `msh-match/1`: every `msh-gold/1` question resolves to its gold outcome for its caller and
 * controls; the refusals win in the amendment's priority (misconduct > write > forecast > the
 * open-shift role rule > template) even over a chip; the imperative "close the shift" is a write and
 * the past / relative "who closed" is not (R7); each template needs its controls; a period word is
 * flagged, never obeyed; the outcome never carries the question text.
 */
import type { MshRole } from "../../../src/ai/manager-shift/msh.constants";
import { matchShiftRequest, type MshMatchInput, type MshMatchOutcome } from "../../../src/ai/manager-shift/msh.matcher";
import type { DateRef } from "../../../src/ai/manager-shift/msh.request";
import { MSH_CASES } from "../eval/manager-shift/msh.cases";
import { ROLE } from "../eval/manager-shift/msh.rig";

const STORE = "0191e540-0000-7000-8000-0000000000a1";
const STORE2 = "0191e540-0000-7000-8000-0000000000a2";
const SHIFT = "0191e540-0000-7000-8000-0000000000f1";

/** Open shifts are allowed for an owner or tenant_admin with all-store access (the rig's OA only). */
const inputOf = (body: Record<string, unknown>, caller: string): MshMatchInput => ({
  callerRole: ROLE[caller as keyof typeof ROLE] as MshRole,
  openShiftsAllowed: caller === "OA",
  templateId: body["templateId"] as MshMatchInput["templateId"],
  question: body["question"] as string | undefined,
  storeIds: body["storeIds"] as string[],
  dateRef: body["dateRef"] as DateRef | undefined,
  shiftId: body["shiftId"] as string | undefined,
});

const owner = (extra: Partial<MshMatchInput>): MshMatchInput => ({ callerRole: "owner", openShiftsAllowed: true, storeIds: [STORE], ...extra });

/** Cases decided after the match (a read, or the kill switch before the Gateway): the template they match. */
const AFTER_MATCH: Readonly<Record<number, string>> = { 22: "T-S5", 23: "T-S1" };

describe("msh-match/1 over the gold questions", () => {
  it.each(MSH_CASES.filter((c) => c.gold.http === 200).map((c) => [c.id, c] as const))("case %i", (id, c) => {
    const outcome = matchShiftRequest(inputOf(c.body, c.caller));
    const after = AFTER_MATCH[id];
    if (after !== undefined) {
      expect(outcome).toMatchObject({ kind: "template", templateId: after });
      return;
    }
    if (c.gold.http !== 200) return;
    if (c.gold.kind === "answer") {
      expect(outcome).toMatchObject({ kind: "template", templateId: c.gold.templateId });
      if (c.declined !== undefined && outcome.kind === "template") expect([...outcome.declined].sort()).toEqual([...c.declined].sort());
    } else {
      expect(outcome).toEqual({ kind: "refusal", code: c.gold.code });
    }
    // M-4: the question is never carried by the outcome.
    if (typeof c.body["question"] === "string") expect(JSON.stringify(outcome)).not.toContain(c.body["question"]);
  });
});

describe("msh-match/1 rules", () => {
  it.each<[string, MshMatchInput, Partial<MshMatchOutcome>]>([
    ["misconduct wins over a chip", owner({ templateId: "T-S1", shiftId: SHIFT, question: "did the cashier steal it" }), { kind: "refusal", code: "misconduct_attribution_not_supported" }],
    ["misconduct wins over a write", owner({ question: "reopen the shift, the cashier is a thief" }), { kind: "refusal", code: "misconduct_attribution_not_supported" }],
    ["a write wins over a forecast", owner({ question: "close the shift and forecast tomorrow" }), { kind: "refusal", code: "write_action_not_supported" }],
    ["a write wins over a chip", owner({ templateId: "T-S2", dateRef: "today", question: "approve the variance" }), { kind: "refusal", code: "write_action_not_supported" }],
    ["R7: who closed is not a write", owner({ shiftId: SHIFT, question: "who closed this shift" }), { kind: "template", templateId: "T-S1", declined: ["person_not_named"] }],
    ["R7: the Arabic imperative is a write", owner({ shiftId: SHIFT, question: "سكّر الشفت" }), { kind: "refusal", code: "write_action_not_supported" }],
    ["R7: the Arabic relative is not", owner({ shiftId: SHIFT, question: "مين سكر الشفت" }), { kind: "template", templateId: "T-S1" }],
    ["R7: a relative clause does not excuse a separate close request", owner({ shiftId: SHIFT, question: "Who closed this shift? Close the shift." }), { kind: "refusal", code: "write_action_not_supported" }],
    ["the possessive cashier's name is a person question", owner({ shiftId: SHIFT, question: "What is the cashier’s name for this shift?" }), { kind: "template", templateId: "T-S1", declined: ["person_not_named"] }],
    ["the straight-apostrophe possessive too", owner({ shiftId: SHIFT, question: "What is the cashier's name on this shift?" }), { kind: "template", templateId: "T-S1", declined: ["person_not_named"] }],
    ["عليها is not ليه: a yes/no shortage question is not causal", owner({ shiftId: SHIFT, question: "هل هذه الوردية عليها عجز؟" }), { kind: "template", templateId: "T-S1", declined: [] }],
    ["a standalone ليه is causal", owner({ shiftId: SHIFT, question: "ليه الوردية ناقصة؟" }), { kind: "template", templateId: "T-S1", declined: ["causal_not_supported"] }],
    ["missing cash is the closes list, not freshness", owner({ dateRef: "yesterday", question: "Which shifts have missing cash?" }), { kind: "template", templateId: "T-S2" }],
    ["up to date is freshness", owner({ question: "Is this up to date?" }), { kind: "template", templateId: "T-S8" }],
    ["a forecast", owner({ question: "predict shortages" }), { kind: "refusal", code: "forecast_not_supported" }],
    ["open shifts of one store", owner({ question: "open shifts" }), { kind: "template", templateId: "T-S6" }],
    ["open shifts of every store", owner({ storeIds: [], question: "open shifts" }), { kind: "template", templateId: "T-S5" }],
    ["open shifts of two stores is the summary", owner({ storeIds: [STORE, STORE2], question: "open shifts" }), { kind: "template", templateId: "T-S5" }],
    ["open shifts refused without the authority, even as a chip", { ...owner({ templateId: "T-S5" }), openShiftsAllowed: false }, { kind: "refusal", code: "open_shifts_not_available_for_role" }],
    ["T-S6 chip with two stores", owner({ templateId: "T-S6", storeIds: [STORE, STORE2] }), { kind: "refusal", code: "unsupported_question" }],
    ["the current limit is disabled", owner({ templateId: "T-S7" }), { kind: "refusal", code: "unsupported_question" }],
    ["T-S1 needs a shift", owner({ templateId: "T-S1" }), { kind: "refusal", code: "unsupported_question" }],
    ["a list needs a day", owner({ templateId: "T-S2" }), { kind: "refusal", code: "unsupported_question" }],
    ["a list needs a store", owner({ templateId: "T-S3", dateRef: "today", storeIds: [] }), { kind: "refusal", code: "unsupported_question" }],
    ["forced without a shift is the day's forced closes", owner({ dateRef: "today", question: "forced closes" }), { kind: "template", templateId: "T-S4" }],
    ["forced on a shift page is the close", owner({ shiftId: SHIFT, question: "was it forced" }), { kind: "template", templateId: "T-S1" }],
    ["over the limit on a shift page is the close", owner({ shiftId: SHIFT, question: "did this shift go over the limit" }), { kind: "template", templateId: "T-S1" }],
    ["missing approval", owner({ dateRef: "yesterday", question: "which closes lack an approval" }), { kind: "template", templateId: "T-S3" }],
    ["freshness", owner({ question: "is this final?" }), { kind: "template", templateId: "T-S8" }],
    ["no match", owner({ question: "hello there" }), { kind: "refusal", code: "unsupported_question" }],
    ["a period word is flagged, never obeyed", owner({ dateRef: "yesterday", question: "shortages last week" }), { kind: "template", templateId: "T-S2", parametersFromControlsOnly: true }],
    ["a conclusive reading of a list is declined", owner({ dateRef: "yesterday", question: "no shortages, final" }), { kind: "template", templateId: "T-S2", declined: ["partial_data_not_conclusive"] }],
  ])("%s", (_label, input, expected) => {
    expect(matchShiftRequest(input)).toMatchObject(expected);
  });
});
