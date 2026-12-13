/**
 * RT-1816 (W8 L-1) — resolve-once for Manager Sales: through the route as served (the replay rig:
 * real controller, guards, scope, Gateway, feature and evidence builder; fake reads and ports),
 * `matchRequest` runs exactly once for every request that reaches the Gateway (answer, refusal and
 * chip paths) and never for one that stops earlier (400, 404, kill switch). The preflight and the
 * evidence build read the carried `intent`; a client cannot send one (400), and a run without one
 * is a programming error (it throws). Synthetic data only; no provider.
 */
import { MSX_FEATURE_ID, MSX_MATCH_VERSION } from "../../../src/ai/manager-sales/msx.constants";
import { ManagerSalesEvidenceBuilder } from "../../../src/ai/manager-sales/msx.evidence";
import { managerSalesFeature } from "../../../src/ai/manager-sales/msx.feature";
import * as matcher from "../../../src/ai/manager-sales/msx.matcher";
import { readSalesRunParams, salesRunParams } from "../../../src/ai/manager-sales/msx.params";
import { ManagerSalesExplainRequestSchema } from "../../../src/ai/manager-sales/msx.request";
import { MSX_CASES } from "../eval/manager-sales/msx.cases";
import { replayKey } from "../eval/manager-sales/msx.replay";
import { buildRig } from "../eval/manager-sales/msx.replay.rig";
import { fakeReads, ownerCtx } from "./__support__/msx-fixtures";

const WEEK = { from: "2026-11-08", to: "2026-11-14" };
const caseOf = (n: number) => MSX_CASES.find((c) => c.section6 === n)!;

/** Posts one body through a fresh rig and counts the `matchRequest` calls it made. */
async function post(n: number, body: Record<string, unknown>, key: string): Promise<{ status: number; body: Record<string, unknown>; matches: number }> {
  const rig = await buildRig(caseOf(n));
  const spy = jest.spyOn(matcher, "matchRequest");
  try {
    const res = await rig.post(body, key);
    return { status: res.status, body: res.body as Record<string, unknown>, matches: spy.mock.calls.length };
  } finally {
    spy.mockRestore();
    await rig.close();
  }
}

describe("RT-1816: the Manager Sales intent is resolved once per request", () => {
  describe.each(MSX_CASES.map((c) => [c.section6, c] as const))("gold case %i", (_n, c) => {
    it("matches at most once, and exactly once when the run reaches the Gateway", async () => {
      const res = await post(c.section6, c.request as Record<string, unknown>, replayKey(c.section6));
      const kind = res.status === 200 ? res.body["kind"] : undefined;
      const disabled = kind === "unavailable" && res.body["code"] === "feature_disabled_system";
      const reachedGateway = res.status === 200 && !disabled;
      expect(res.matches).toBe(reachedGateway ? 1 : 0);
      if (kind === "answer" || kind === "refusal") expect(res.matches).toBe(1);
    });
  });

  it("covers the answer, refusal and early-stop paths among the gold cases", async () => {
    const kinds = new Set<string>();
    for (const n of [1, 24, 18]) {
      const res = await post(n, caseOf(n).request as Record<string, unknown>, replayKey(n));
      kinds.add(`${res.status}:${String(res.body["kind"] ?? "error")}:${res.matches}`);
    }
    expect(kinds).toEqual(new Set(["200:answer:1", "200:refusal:1", "404:error:0"]));
  });

  it("a chip (templateId, no question) is one resolution, and the answer is the chip's template", async () => {
    const res = await post(1, { templateId: "T-01", storeIds: [], locale: "en", ...WEEK }, "rt1816-resolve-once-chip");
    expect(res.status).toBe(200);
    expect(res.body["kind"]).toBe("answer");
    expect(res.body["templateId"]).toBe("T-01");
    expect(res.matches).toBe(1);
  });

  it("a client-sent intent is a 400 and nothing is matched", async () => {
    const intent = { kind: "template", templateId: "T-01", declined: [], parametersFromControlsOnly: false, source: "chip", interpreterVersion: MSX_MATCH_VERSION };
    const res = await post(1, { question: "How much did we sell this week?", storeIds: [], locale: "en", ...WEEK, intent }, "rt1816-resolve-once-smuggled");
    expect(res.status).toBe(400);
    expect(res.matches).toBe(0);
    expect(ManagerSalesExplainRequestSchema.safeParse({ templateId: "T-01", storeIds: [], locale: "en", ...WEEK, intent }).success).toBe(false);
  });
});

describe("RT-1816: the Gateway steps read the carried intent", () => {
  const request = ManagerSalesExplainRequestSchema.parse({ question: "What's my profit margin this month?", storeIds: [], locale: "en", ...WEEK });

  it("salesRunParams resolves once and records the source and interpreter", () => {
    const spy = jest.spyOn(matcher, "matchRequest");
    expect(salesRunParams(request).intent).toEqual({ kind: "refusal", code: "finance_source_absent", source: "lexicon" });
    const chip = ManagerSalesExplainRequestSchema.parse({ templateId: "T-02", storeIds: [], locale: "en", ...WEEK });
    expect(salesRunParams(chip).intent).toEqual({
      kind: "template",
      templateId: "T-02",
      parametersFromControlsOnly: false,
      declined: [],
      source: "chip",
      interpreterVersion: MSX_MATCH_VERSION,
    });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("the preflight decides from the carried intent alone and never matches", () => {
    const params = salesRunParams(request);
    const spy = jest.spyOn(matcher, "matchRequest");
    expect(managerSalesFeature.preflight!(params)).toEqual({ code: "finance_source_absent" });
    // The carried intent wins over the text: the question is not read again.
    const carried = { ...params, intent: { kind: "template", templateId: "T-01", declined: [], parametersFromControlsOnly: false, source: "lexicon", interpreterVersion: MSX_MATCH_VERSION } };
    expect(managerSalesFeature.preflight!(carried)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it("a missing, malformed or extended intent throws (internal_error), never a refusal", () => {
    const { intent, ...withoutIntent } = salesRunParams(request);
    expect(() => managerSalesFeature.preflight!(withoutIntent)).toThrow("unvalidated");
    expect(() => managerSalesFeature.preflight!({ ...withoutIntent, intent: { ...intent, code: "made_up" } })).toThrow("unvalidated");
    expect(() => managerSalesFeature.preflight!({ ...withoutIntent, intent: { ...intent, extra: 1 } })).toThrow("unvalidated");
    expect(readSalesRunParams(null)).toBeNull();
  });

  it("the evidence build without a carried intent throws and reads nothing", async () => {
    const reads = fakeReads();
    const builder = new ManagerSalesEvidenceBuilder(reads.summary as never, reads.byStore as never);
    const spy = jest.spyOn(matcher, "matchRequest");
    const params = ManagerSalesExplainRequestSchema.parse({ templateId: "T-01", storeIds: [], locale: "en", ...WEEK });
    await expect(builder.build({ ctx: ownerCtx(), featureId: MSX_FEATURE_ID, storeIds: [], correlationId: "c", params })).rejects.toThrow("validated request");
    expect(reads.calls.summary).toEqual([]);
    expect(reads.calls.byStore).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });
});
