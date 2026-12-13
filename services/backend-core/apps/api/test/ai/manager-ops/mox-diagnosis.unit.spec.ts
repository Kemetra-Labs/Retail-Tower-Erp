/**
 * RT-1667 — the first failing boundary of one sale: a pure function of enum values. "Posted" is
 * proven only by `posted` with a non-null document ref; `unknown` is never "not posted".
 */
import { diagnose, type DiagnosisInput } from "../../../src/ai/manager-ops/mox.diagnosis";
import { diagnosisItem, parseDiagnosis, type Diagnosis } from "../../../src/ai/manager-ops/mox.pack";
import { evidencePaths, leakedCanaries, unapprovedPaths } from "../_support/evidence-allowlist";

const erp = (sale: string, saleDocumentRef: string | null = null, reversal: string | null = null): DiagnosisInput["erpPosting"] => ({ sale, saleDocumentRef, reversal });

describe("mox diagnosis (E1 boundary vocabulary)", () => {
  it.each<[string, DiagnosisInput, string, string, string[], string[], boolean]>([
    ["failed-retryable", { syncStatus: "failed-retryable", erpPosting: null, backlog: "not_walked" }, "bc_sale_processing", "A3", [], [], false],
    ["failed-needs-repair", { syncStatus: "failed-needs-repair", erpPosting: null, backlog: "not_walked" }, "bc_sale_processing", "A4", [], [], false],
    ["captured", { syncStatus: "captured", erpPosting: null, backlog: "not_walked" }, "undetermined", "A2", ["processing_pending"], [], false],
    ["future sync value", { syncStatus: "archived", erpPosting: null, backlog: "not_walked" }, "undetermined", "U1", ["state_unknown"], [], false],
    ["ERP failed, matched", { syncStatus: "synced", erpPosting: erp("failed"), backlog: "matched" }, "erp_sale_posting", "B3", [], [], false],
    ["ERP failed, no backlog row", { syncStatus: "synced", erpPosting: erp("failed"), backlog: "no_match" }, "erp_sale_posting", "B3", [], [], false],
    ["ERP failed, unrecognised class", { syncStatus: "synced", erpPosting: erp("failed"), backlog: "matched_unrecognised" }, "erp_sale_posting", "B4", [], [], false],
    ["ERP failed, walk capped", { syncStatus: "synced", erpPosting: erp("failed"), backlog: "walk_capped" }, "erp_sale_posting", "B5", [], [], false],
    ["reversal failed", { syncStatus: "synced", erpPosting: erp("posted", "SINV-1", "failed"), backlog: "not_walked" }, "erp_reversal_posting", "C3", [], [], false],
    ["posted with ref", { syncStatus: "synced", erpPosting: erp("posted", "SINV-1"), backlog: "not_walked" }, "none_failed", "B1", [], [], true],
    ["posted without ref", { syncStatus: "synced", erpPosting: erp("posted", null), backlog: "not_walked" }, "undetermined", "B1", [], ["posting_not_proven"], false],
    ["posted, reversal unknown", { syncStatus: "synced", erpPosting: erp("posted", "SINV-1", "unknown"), backlog: "not_walked" }, "undetermined", "C4", ["state_unknown"], [], true],
    ["pending", { syncStatus: "synced", erpPosting: erp("pending"), backlog: "not_walked" }, "none_failed", "B2", ["posting_pending"], [], false],
    ["pending, reversal pending", { syncStatus: "synced", erpPosting: erp("pending", null, "pending"), backlog: "not_walked" }, "none_failed", "B2", ["posting_pending"], [], false],
    ["pending, reversal unknown", { syncStatus: "synced", erpPosting: erp("pending", null, "unknown"), backlog: "not_walked" }, "undetermined", "C4", ["state_unknown"], [], false],
    ["pending, future reversal value", { syncStatus: "synced", erpPosting: erp("pending", null, "queued_v2"), backlog: "not_walked" }, "undetermined", "C4", ["state_unknown"], [], false],
    ["unknown", { syncStatus: "synced", erpPosting: erp("unknown"), backlog: "not_walked" }, "undetermined", "B7", ["state_unknown"], ["posting_not_proven"], false],
    ["future ERP value", { syncStatus: "synced", erpPosting: erp("queued_v2"), backlog: "not_walked" }, "undetermined", "B7", ["state_unknown"], ["posting_not_proven"], false],
  ])("%s", (_label, input, boundary, rule, notices, declined, postedProven) => {
    const out = diagnose(input);
    expect(out.firstFailingBoundary).toBe(boundary);
    expect(out.rule).toBe(rule);
    expect(out.notices).toEqual(notices);
    expect(out.declined).toEqual(declined);
    expect(out.postedProven).toBe(postedProven);
  });

  it("maps states 1:1 from the enums, an unknown value to `unknown`, an unread detail to `not_read`", () => {
    expect(diagnose({ syncStatus: "archived", erpPosting: null, backlog: "not_walked" })).toMatchObject({ syncState: "unknown", erpPostingState: "not_read" });
    expect(diagnose({ syncStatus: "synced", erpPosting: erp("queued_v2"), backlog: "not_walked" })).toMatchObject({ syncState: "synced", erpPostingState: "unknown" });
    expect(diagnose({ syncStatus: "synced", erpPosting: erp("pending"), backlog: "not_walked" })).toMatchObject({ erpPostingState: "pending" });
  });
});

describe("mox diagnosis pack item (RT-1817: an explicit projection, never a spread)", () => {
  const DIAGNOSIS_PATHS: ReadonlySet<string> = new Set([
    "diagnosis", "diagnosis.syncState", "diagnosis.erpPostingState", "diagnosis.firstFailingBoundary", "diagnosis.rule",
  ]);
  const d: Diagnosis = { syncState: "synced", erpPostingState: "failed", firstFailingBoundary: "erp_sale_posting", rule: "B4" };

  it("emits exactly the four Diagnosis fields, and parseDiagnosis reads them back unchanged", () => {
    const pack = { items: [diagnosisItem(d)] };
    expect(unapprovedPaths(evidencePaths(pack, { withFields: true }), DIAGNOSIS_PATHS)).toEqual([]);
    expect([...evidencePaths(pack, { withFields: true })].sort()).toEqual([...DIAGNOSIS_PATHS].sort());
    expect(parseDiagnosis(pack)).toEqual(d);
  });

  it("drops a field the Diagnosis object carries beyond its four (forbidden-field canary)", () => {
    const canary = "RT-1817-DIAGNOSIS-CANARY";
    const widened = { ...d, s8CanaryField: canary, tenantRef: canary } as Diagnosis;
    const pack = { items: [diagnosisItem(widened)] };
    expect(leakedCanaries(pack, [canary])).toEqual([]);
    expect(unapprovedPaths(evidencePaths(pack, { withFields: true }), DIAGNOSIS_PATHS)).toEqual([]);
  });
});
