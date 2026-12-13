/**
 * RT-1816 (W8 L-1) — the Manager Sales language descriptor agrees with the code: its codes are the
 * constants, every template has a summary, it has at least three synthetic examples per dialect, and
 * the deterministic `msx-match/1` resolves every example as the descriptor states.
 */
import { MSX_DECLINES, MSX_FEATURE_ID, MSX_MATCH_VERSION, MSX_REFUSAL_CODES, MSX_TEMPLATE_IDS } from "../../../src/ai/manager-sales/msx.constants";
import { MSX_DESCRIPTOR } from "../../../src/ai/manager-sales/msx.descriptor";
import { matchRequest } from "../../../src/ai/manager-sales/msx.matcher";

describe("MSX_DESCRIPTOR", () => {
  it("names the feature, the unchanged match version and the closed codes", () => {
    expect(MSX_DESCRIPTOR.featureId).toBe(MSX_FEATURE_ID);
    expect(MSX_DESCRIPTOR.matchVersion).toBe(MSX_MATCH_VERSION);
    expect(MSX_DESCRIPTOR.matchVersion).toBe("msx-match/1");
    expect(MSX_DESCRIPTOR.templates.map((t) => t.id)).toEqual([...MSX_TEMPLATE_IDS]);
    expect(MSX_DESCRIPTOR.refusalCodes).toEqual(MSX_REFUSAL_CODES);
    expect(MSX_DESCRIPTOR.declineCodes).toEqual(MSX_DECLINES);
    for (const code of MSX_DESCRIPTOR.preReadRefusals) expect(MSX_DESCRIPTOR.refusalCodes).toContain(code);
    for (const t of MSX_DESCRIPTOR.templates) expect(t.summary).toMatch(/^[\x20-\x7e]{10,120}$/);
  });

  it("has at least three examples per dialect", () => {
    for (const dialect of ["ar-EG", "ar-Gulf", "ar-MSA", "en", "mixed"] as const) {
      expect(MSX_DESCRIPTOR.examples.filter((e) => e.dialect === dialect).length).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(MSX_DESCRIPTOR.examples.map((e) => [e.dialect, e.text, e] as const))("%s %s resolves as stated", (_d, _t, example) => {
    const outcome = matchRequest({ question: example.text, storeCount: 0, from: "2026-11-08", to: "2026-11-14" });
    if ("templateId" in example.expect) expect(outcome).toMatchObject({ kind: "template", templateId: example.expect.templateId });
    else expect(outcome).toEqual({ kind: "refusal", code: example.expect.refusal });
  });
});
