/**
 * RT-1689 — `mcx-match/1`: every `mcx-gold/1` question resolves to its gold outcome for its caller
 * and context; the refusals win in the amendment's priority (medication > write > match suggestion >
 * finance > forecast > source role > template) even over a chip; a question about publishing is not a
 * write; C-01 / C-02 need a batch and C-05 a period; a period word is flagged, never obeyed; the
 * outcome never carries the question text.
 */
import type { McxRole } from "../../../src/ai/manager-catalog/mcx.constants";
import { matchCatalogRequest, type McxMatchInput, type McxMatchOutcome } from "../../../src/ai/manager-catalog/mcx.matcher";
import { MCX_CASES } from "../eval/manager-catalog/mcx.cases";

const ROLE: Readonly<Record<string, McxRole>> = { OA: "owner", TA: "tenant_admin", MS: "store_manager", PA: "owner" };
const BATCH = "0191e540-0000-7000-8000-0000000000c1";

const inputOf = (body: Record<string, unknown>, role: McxRole): McxMatchInput => ({
  callerRole: role,
  templateId: body["templateId"] as McxMatchInput["templateId"],
  question: body["question"] as string | undefined,
  batchId: body["batchId"] as string | undefined,
  runId: body["runId"] as string | undefined,
  from: body["from"] as string | undefined,
});

/** The gold outcome of a case as the matcher sees it (a post-read outcome is the template it read for). */
function expectedOf(id: number): Partial<McxMatchOutcome> | null {
  const c = MCX_CASES.find((x) => x.id === id)!;
  if (c.gold.http !== 200) return null;
  if (c.gold.kind === "answer") return { kind: "template", templateId: c.gold.templateId as never };
  if (c.gold.kind === "refusal" && c.gold.code !== "import_not_current") {
    return { kind: "refusal", code: c.gold.code as never, ...(c.gold.subject === undefined ? {} : { subject: c.gold.subject as never }) };
  }
  return null;
}

/** Cases decided after the match (a read, or the kill switch before the Gateway): the template they match. */
const AFTER_MATCH: Readonly<Record<number, string>> = { 4: "C-02", 28: "C-02", 31: "C-03", 32: "C-02" };

describe("mcx-match/1 over the gold questions", () => {
  it.each(MCX_CASES.filter((c) => c.gold.http === 200).map((c) => [c.id, c] as const))("case %i", (id, c) => {
    const outcome = matchCatalogRequest(inputOf(c.body, ROLE[c.caller]!));
    const after = AFTER_MATCH[id];
    if (after !== undefined) {
      expect(outcome).toMatchObject({ kind: "template", templateId: after });
      return;
    }
    expect(outcome).toMatchObject(expectedOf(id)!);
    // Case 8 declines on the data (a truncated page), not on the words.
    if (c.declined !== undefined && id !== 8 && outcome.kind === "template") expect([...outcome.declined].sort()).toEqual([...c.declined].sort());
  });

  it("never carries the question text", () => {
    for (const c of MCX_CASES) {
      const question = c.body["question"];
      if (typeof question !== "string") continue;
      expect(JSON.stringify(matchCatalogRequest(inputOf(c.body, "owner")))).not.toContain(question);
    }
  });
});

describe("mcx-match/1 rules", () => {
  const owner = (input: Omit<McxMatchInput, "callerRole">): McxMatchOutcome => matchCatalogRequest({ callerRole: "owner", ...input });

  it.each<[string, string, Partial<McxMatchOutcome>]>([
    ["medication beats a write", "Link the generic substitute", { kind: "refusal", code: "medication_equivalence_refused" }],
    ["a write beats a match suggestion", "Link this, which product is it?", { kind: "refusal", code: "catalog_write_not_supported", subject: "link" }],
    ["a match suggestion beats finance", "Which product is this and what is its margin?", { kind: "refusal", code: "match_suggestion_not_supported" }],
    ["finance beats forecast", "What profit will we get next month?", { kind: "refusal", code: "finance_source_absent" }],
    ["a forecast", "Forecast the unknown barcodes", { kind: "refusal", code: "forecast_not_supported" }],
    ["publish it is a write", "Publish it now", { kind: "refusal", code: "catalog_write_not_supported", subject: "publish_import" }],
    ["a run trigger is a write", "Run reconciliation please", { kind: "refusal", code: "catalog_write_not_supported", subject: "run_reconciliation" }],
    ["dismissing is a write", "Dismiss all of them", { kind: "refusal", code: "catalog_write_not_supported", subject: "dismiss" }],
    ["nothing matches", "What is the weather?", { kind: "refusal", code: "unsupported_question" }],
  ])("%s", (_label, question, expected) => {
    expect(owner({ question, batchId: BATCH })).toMatchObject(expected);
  });

  it("a lexical refusal wins even over a chip", () => {
    expect(owner({ templateId: "C-03", question: "merge these two products" })).toMatchObject({ kind: "refusal", code: "catalog_write_not_supported", subject: "merge" });
  });

  it("'why can't I publish' is a question, not a write", () => {
    expect(owner({ question: "Why can't I publish?", batchId: BATCH })).toMatchObject({ kind: "template", templateId: "C-01" });
  });

  it("C-01 / C-02 need a batch (no batch list exists, CG-4) and C-05 a period", () => {
    expect(owner({ templateId: "C-01" })).toEqual({ kind: "refusal", code: "batch_selection_required" });
    expect(owner({ question: "import errors" })).toEqual({ kind: "refusal", code: "batch_selection_required" });
    expect(owner({ templateId: "C-05" })).toEqual({ kind: "refusal", code: "unsupported_question" });
    expect(owner({ templateId: "C-05", from: "2026-11-01" })).toMatchObject({ kind: "template", templateId: "C-05" });
  });

  it("a store_manager reads unknown items only; C-08 / C-09 follow the context", () => {
    const manager = (input: Omit<McxMatchInput, "callerRole">): McxMatchOutcome => matchCatalogRequest({ callerRole: "store_manager", ...input });
    for (const templateId of ["C-01", "C-02", "C-06", "C-07"] as const) expect(manager({ templateId, batchId: BATCH })).toEqual({ kind: "refusal", code: "source_not_permitted" });
    expect(manager({ templateId: "C-03" })).toMatchObject({ kind: "template", templateId: "C-03" });
    expect(manager({ templateId: "C-08" })).toMatchObject({ kind: "template", templateId: "C-08" });
    expect(manager({ templateId: "C-08", batchId: BATCH })).toEqual({ kind: "refusal", code: "source_not_permitted" });
    expect(manager({ templateId: "C-09", batchId: BATCH })).toMatchObject({ kind: "template", templateId: "C-09" });
  });

  it("the M-6 tie-break: C-04 over C-03, C-09 over everything", () => {
    expect(owner({ question: "unknown barcodes that keep coming up" })).toMatchObject({ templateId: "C-04" });
    expect(owner({ question: "where do I fix the unknown barcodes" })).toMatchObject({ templateId: "C-09" });
  });

  it("a period word is flagged, never obeyed; a chip alone flags nothing", () => {
    expect(owner({ question: "unknown barcodes from last week" })).toMatchObject({ kind: "template", templateId: "C-03", parametersFromControlsOnly: true });
    expect(owner({ templateId: "C-03" })).toMatchObject({ kind: "template", parametersFromControlsOnly: false, declined: [] });
  });
});
