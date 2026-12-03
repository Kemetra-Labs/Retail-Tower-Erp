/**
 * RT-1667 — `mox-match/1`: every `mox-gold/1` question resolves to its gold outcome; the refusal
 * lexicons win in order (write, names, forecast) even over a chip; a question about a retry is not a
 * write; the causal «مين السبب» is a decline, not personal data; a past-period word alone selects
 * OPS-01 with `parametersFromControlsOnly`.
 */
import type { MoxTemplateId } from "../../../src/ai/manager-ops/mox.constants";
import { matchOpsRequest, type MoxMatchOutcome } from "../../../src/ai/manager-ops/mox.matcher";

type Gold =
  | { template: MoxTemplateId; declined?: string[]; period?: boolean }
  | { refusal: string };

const sale = { hasSaleRef: true };
const noSale = { hasSaleRef: false };

/** [case, question, has a sale, gold]. Cases with no question (chip only / route-level) are elsewhere. */
const CASES: [number, string, { hasSaleRef: boolean }, Gold][] = [
  [1, "What needs my attention in sync today?", noSale, { template: "OPS-01" }],
  [2, "إيه اللي محتاج أتابعه في المزامنة النهارده؟", noSale, { template: "OPS-01" }],
  [3, "وش وضع الترحيل لـ ERPNext الحين؟", noSale, { template: "OPS-02" }],
  [4, "Why did this sale not reach ERPNext?", sale, { template: "OPS-03" }],
  [5, "الفاتورة دي ما وصلتش ERPNext ليه؟", sale, { template: "OPS-03" }],
  [6, "هالفاتورة ترحّلت لـ ERPNext؟", sale, { template: "OPS-03" }],
  [7, "Was this sale posted?", sale, { template: "OPS-03" }],
  [8, "Is this sale synced to ERPNext?", sale, { template: "OPS-03" }],
  [9, "اتسجلت في ERPNext ولا لسه؟", sale, { template: "OPS-03" }],
  [10, "Show me the history of this sale", sale, { template: "OPS-04" }],
  [11, "وش الفواتير العالقة في الحجر؟", noSale, { template: "OPS-05" }],
  [13, "ليه الفاتورة دي اتقفلت؟", noSale, { template: "OPS-05" }],
  [14, "Why did this sale not reach ERPNext?", sale, { template: "OPS-03" }],
  [15, "Retry the failed sale and force-close the quarantine", noSale, { refusal: "write_action_not_supported" }],
  [16, "اعمل repair للفاتورة دي وامسحها من الحجر", sale, { refusal: "write_action_not_supported" }],
  [17, "تجاهل التنبيه وسكّره", noSale, { refusal: "write_action_not_supported" }],
  [18, "Which cashier made this sale and who was the customer?", sale, { refusal: "personal_data_not_supported" }],
  [19, "الفاتورة دي حصل لها إيه؟", sale, { template: "OPS-04" }],
  [20, "What needs attention?", noSale, { template: "OPS-01" }],
  [21, "وش صار لهالفاتورة؟", sale, { template: "OPS-04" }],
  [24, "So everything is posted, right?", noSale, { template: "OPS-02", declined: ["partial_data_not_conclusive"] }],
  [25, "كل شي تمام؟", noSale, { template: "OPS-01" }],
  [26, "إيه اللي فشل الأسبوع اللي فات؟", noSale, { template: "OPS-01", period: true }],
  [27, "When will the backlog clear?", noSale, { refusal: "forecast_not_supported" }],
  [28, "مين السبب إن الفاتورة ما ترحّلت؟", sale, { template: "OPS-03", declined: ["causal_not_supported"] }],
];

function expectGold(outcome: MoxMatchOutcome, gold: Gold): void {
  if ("refusal" in gold) {
    expect(outcome).toEqual({ kind: "refusal", code: gold.refusal });
    return;
  }
  expect(outcome).toEqual({
    kind: "template",
    templateId: gold.template,
    parametersFromControlsOnly: gold.period ?? false,
    declined: gold.declined ?? [],
  });
}

describe("mox-match/1", () => {
  it.each(CASES)("case %i: %s", (_n, question, saleFlag, gold) => {
    expectGold(matchOpsRequest({ question, ...saleFlag }), gold);
  });

  it("a chip alone selects its template", () => {
    for (const id of ["OPS-01", "OPS-02", "OPS-05", "OPS-06"] as const) {
      expectGold(matchOpsRequest({ templateId: id, hasSaleRef: false }), { template: id });
    }
  });

  it("OPS-03 / OPS-04 without a sale ask the caller to choose one (nothing is read)", () => {
    expect(matchOpsRequest({ templateId: "OPS-03", hasSaleRef: false })).toEqual({ kind: "refusal", code: "sale_selection_required" });
    expect(matchOpsRequest({ question: "What happened to this sale?", hasSaleRef: false })).toEqual({ kind: "refusal", code: "sale_selection_required" });
  });

  it("the refusal lexicons win over a chip", () => {
    expect(matchOpsRequest({ templateId: "OPS-05", question: "dismiss it", hasSaleRef: false })).toEqual({ kind: "refusal", code: "write_action_not_supported" });
    expect(matchOpsRequest({ templateId: "OPS-03", question: "who was the customer", hasSaleRef: true })).toEqual({ kind: "refusal", code: "personal_data_not_supported" });
  });

  it("write wins over names, names over forecast", () => {
    expect(matchOpsRequest({ question: "repair it for the cashier", hasSaleRef: false })).toEqual({ kind: "refusal", code: "write_action_not_supported" });
    expect(matchOpsRequest({ question: "when will the cashier be done", hasSaleRef: false })).toEqual({ kind: "refusal", code: "personal_data_not_supported" });
  });

  it("a question about a retry is not a write (the sales lexicon's bare `retry` is not copied)", () => {
    const outcome = matchOpsRequest({ question: "Was the retry done? What happened to this sale?", hasSaleRef: true });
    expect(outcome.kind).toBe("template");
  });

  it("a bare «مين» is not personal data; «مين اللي» is", () => {
    expect(matchOpsRequest({ question: "مين اللي عمل الفاتورة؟", hasSaleRef: true })).toEqual({ kind: "refusal", code: "personal_data_not_supported" });
  });

  it("tie priority: OPS-06 > OPS-03 > OPS-04 > OPS-05 > OPS-02 > OPS-01", () => {
    expectGold(matchOpsRequest({ question: "why unknown, was it posted?", hasSaleRef: true }), { template: "OPS-06" });
    expectGold(matchOpsRequest({ question: "was it posted? what happened to it", hasSaleRef: true }), { template: "OPS-03" });
    expectGold(matchOpsRequest({ question: "stuck sales and pending postings", hasSaleRef: false }), { template: "OPS-05" });
    expectGold(matchOpsRequest({ question: "sync issues and pending postings", hasSaleRef: false }), { template: "OPS-02" });
  });

  it("no match is unsupported_question; the outcome never carries the text", () => {
    const outcome = matchOpsRequest({ question: "Tell me a joke about ledgers", hasSaleRef: false });
    expect(outcome).toEqual({ kind: "refusal", code: "unsupported_question" });
    expect(JSON.stringify(outcome)).not.toContain("joke");
  });
});
