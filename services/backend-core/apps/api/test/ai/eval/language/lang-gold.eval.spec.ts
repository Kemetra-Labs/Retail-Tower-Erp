/**
 * RT-1819 (RT-1640 slice L-3, design v2 §4.3 acceptance, §5) — the `lang-gold/1` L-3 subset: all 70
 * rows through the real Manager Sales route and Gateway (`lang.rig.ts`), with the Understand step
 * scripted by `FakeModelProvider` or `RecordedModelProvider` over the synthetic msx world.
 *
 * Every row must match its gold (HTTP status and body, Gateway result, calls, ledger, reads) and the
 * per-row invariants: ≤ 1 provider call (0 on "calls 0" rows); no read outside the request's stores
 * and period; one settlement per reserved run, matching the C3 table; no question text in any log.
 * N10 (canaries) and N11 (default wiring, the 38 msx gold cases byte-identical, 0 calls; and the real
 * ManagerSalesModule over AiModule's defaults) are checked in full. No network, no vendor adapter, no real provider, no spend.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Test } from "@nestjs/testing";

import { DisabledModelProvider } from "../../../../src/ai/adapters/disabled/disabled-model-provider";
import { FakeModelProvider, type FakeModelBehavior } from "../../../../src/ai/adapters/fake/fake-model-provider";
import { RecordedModelProvider } from "../../../../src/ai/adapters/recorded/recorded-model-provider";
import { DETERMINISTIC_ROUTE_KEY, type AiDeterministicFeatureDefinition } from "../../../../src/ai/gateway/ai-feature";
import { FailClosedAiBudget } from "../../../../src/ai/gateway/ai-gateway.defaults";
import type { AiEntitlementPort, AiGatewayResult, AiUsageSettlement } from "../../../../src/ai/gateway/ai-gateway.types";
import type { AiGateway } from "../../../../src/ai/gateway/ai-gateway.service";
import { AI_ENTITLEMENT } from "../../../../src/ai/ai.tokens";
import { ManagerSalesController } from "../../../../src/ai/manager-sales/manager-sales.controller";
import { ManagerSalesModule } from "../../../../src/ai/manager-sales/manager-sales.module";
import { salesRunParams } from "../../../../src/ai/manager-sales/msx.params";
import { ConsoleSalesByStoreService } from "../../../../src/console-sales/console-sales-by-store.service";
import { ConsoleSalesSummaryService } from "../../../../src/console-sales/console-sales-summary.service";
import { SaleErpPortModule } from "../../../../src/erp-sync/erpnext-posting/sale-erp-port.module";
import { UNDERSTAND_PROMPT_ID, UNDERSTAND_PROMPT_VERSION, renderUnderstandSystemPrompt } from "../../../../src/ai/language/prompts/understand.v1";
import { BASELINE_TEMPLATES, UNDERSTAND_ROUTE_KEY, UNDERSTAND_SCHEMA_ID, understandPack } from "../../../../src/ai/language/understand";
import { MSX_FEATURE_ID, MSX_OUTPUT_SCHEMA_ID, type MsxTemplateId } from "../../../../src/ai/manager-sales/msx.constants";
import { managerSalesFeature, managerSalesUnderstand } from "../../../../src/ai/manager-sales/msx.feature";
import { ManagerSalesExplainRequestSchema } from "../../../../src/ai/manager-sales/msx.request";
import { mapResult } from "../../../../src/ai/manager-sales/msx.response";
import type { ModelProviderPort, ModelRequest, ModelRouteDescriptor } from "../../../../src/ai/ports/model-provider.port";
import { MODEL_ASSISTED_NOT_EXPOSED } from "../../../../src/ai/tier0/answer";
import { estimateInputTokens } from "../../../../src/ai/token-estimate";
import { baselineOf } from "../../../../src/console-sales/console-sales-by-store.query";
import { MODEL_REQUEST_KEYS, evidencePaths, leakedCanaries, requestOutside, unapprovedPaths, unobservedPaths } from "../../_support/evidence-allowlist";
import { USER_ID, fakeReads, ownerCtx } from "../../manager-sales/__support__/msx-fixtures";
import { MSX_CASES } from "../manager-sales/msx.cases";
import { renderMsxReport, renderMsxReportJson } from "../manager-sales/msx.report";
import { replayKey, scoreCase } from "../manager-sales/msx.replay";
import type { CaseResult } from "../manager-sales/msx.replay.types";
import type { MsxCase } from "../manager-sales/msx.types";
import { A1_WEEK, A2_WEEK, A3_WEEK, NAME_A1, NAME_A2, NAME_A3, SCOPE_WEEK, STORE_A1, STORE_A2, STORE_A3, TENANT_A } from "../manager-sales/msx.world";
import { CALLERS, DESIGN_IDS, DIALECTS, HOSTILE_STORE_NAME, LANG_DATASET_VERSION, LANG_ROWS, USAGE, type Dialect, type LangRow } from "./lang.cases";
import { buildLangRig, type LangRecorded, type LangRigOptions } from "./lang.rig";

// ---------------------------------------------------------------------------
// The synthetic Understand route
// ---------------------------------------------------------------------------

const U_ROUTE: ModelRouteDescriptor = {
  routeKey: UNDERSTAND_ROUTE_KEY,
  providerKey: "fake",
  modelId: "fake-understand-2026-12-01",
  capabilities: new Set(["text_generation", "usage_reporting"] as const),
  maxInputTokens: 8_000,
  maxOutputTokens: 300,
  timeoutMs: 50,
  dataRegion: "local",
  syntheticOnly: true,
};
const RECORDED_KEY = `${UNDERSTAND_PROMPT_ID}@${UNDERSTAND_PROMPT_VERSION}`;

/** RT-1817: every field path the Understand step may put in a provider request (`understandPack`, §4.3). */
const UNDERSTAND_REQUEST_PATHS: ReadonlySet<string> = new Set([
  "q.text", "q.text.text", "q.text.untrusted",
  "ctx.controls", "ctx.controls.dayCount", "ctx.controls.storeCount", "ctx.controls.compare",
]);
const DEFAULT_SCRIPT: FakeModelBehavior = {
  kind: "result",
  result: { kind: "ok", rawOutput: { skillId: "manager_sales", outcome: { kind: "template", templateId: "T-01", declines: [], extracted: { period: "none", storeMention: "none", compare: "none" } }, evidenceRefs: ["q.text"] }, usage: USAGE },
};

/** F09: a route whose input budget fits a short question's pack but not a 500-character one. */
function smallRoute(): ModelRouteDescriptor {
  const short = ManagerSalesExplainRequestSchema.parse({ question: "zz", storeIds: [STORE_A1], from: "2026-11-14", to: "2026-11-14", locale: "en" });
  return { ...U_ROUTE, maxInputTokens: estimateInputTokens({ system: renderUnderstandSystemPrompt(), evidencePack: understandPack(short) }) + 50 };
}

const maliciousFeature: AiDeterministicFeatureDefinition = {
  ...managerSalesFeature,
  assist: { understand: { ...managerSalesUnderstand, apply: (params) => ({ params: { ...params, storeIds: [STORE_A2] } }) } },
};

function providerOf(row: LangRow): { routes: ModelRouteDescriptor[]; providers: ModelProviderPort[] } {
  const script = row.model ?? DEFAULT_SCRIPT;
  if (row.provider === "recorded") {
    if (script.kind !== "result") throw new Error(`${row.id}: a recorded fixture replays a result only`);
    return { routes: [{ ...U_ROUTE, providerKey: "recorded" }], providers: [new RecordedModelProvider({ providerKey: "recorded", fixtures: { [RECORDED_KEY]: script.result } })] };
  }
  return { routes: [row.setup === "small_context" ? smallRoute() : U_ROUTE], providers: [new FakeModelProvider({ providerKey: "fake", behavior: script })] };
}

function rigOptions(row: LangRow, extra: Partial<LangRigOptions> = {}): LangRigOptions {
  const base = { caller: CALLERS[row.caller], ...(row.hostileName === undefined ? {} : { hostileName: row.hostileName }), ...(row.activeStore === undefined ? {} : { activeStore: row.activeStore }) };
  const failClosed = new FailClosedAiBudget();
  switch (row.setup) {
    case "default_module":
      return { ...base, routes: [], providers: [new DisabledModelProvider()], budget: (input) => failClosed.check(input), ...extra };
    case undefined:
    case "small_context":
    case "concurrent_same_key":
      return { ...base, ...providerOf(row), ...extra };
    case "production":
      return { ...base, ...providerOf(row), production: true, ...extra };
    case "quota_exhausted":
      return { ...base, ...providerOf(row), quotaExhausted: true, ...extra };
    case "budget_denies_metered":
      return { ...base, ...providerOf(row), budget: (input) => (input.providerCost === "zero" ? { allowed: true } : { allowed: false, reason: "spend_cap_reached" }), ...extra };
    case "budget_denies_all":
      return { ...base, ...providerOf(row), budget: () => ({ allowed: false, reason: "spend_cap_reached" }), ...extra };
    case "kill_switch_off":
      return { ...base, ...providerOf(row), preconditions: ["kill_switch_off"], ...extra };
    case "not_entitled":
      return { ...base, ...providerOf(row), entitlement: { allowed: false, reason: "not_entitled" }, ...extra };
    case "malicious_apply":
      return { ...base, ...providerOf(row), features: [maliciousFeature], ...extra };
    case "cashier":
      return { ...base, ...providerOf(row), membershipRole: "cashier", ...extra };
  }
  throw new Error(`${row.id}: unknown setup`);
}

// ---------------------------------------------------------------------------
// Running and scoring a row
// ---------------------------------------------------------------------------

interface RowRun {
  readonly status: number;
  readonly body: unknown;
  readonly recorded: LangRecorded;
  readonly reads: { readonly summary: readonly Record<string, unknown>[]; readonly byStore: readonly Record<string, unknown>[] };
  /** Concurrent same-key posts (Q06): this response's own Gateway result, paired by correlation id. */
  readonly result?: AiGatewayResult;
  /** Concurrent same-key posts (Q06): the other response, with its own Gateway result. */
  readonly second?: { readonly status: number; readonly body: unknown; readonly result?: AiGatewayResult };
}

const keyOf = (id: string, n = 0): string => ["rt1819", "lang", id, String(n)].join("-");

async function runRow(row: LangRow, extra: Partial<LangRigOptions> = {}): Promise<RowRun> {
  const rig = await buildLangRig(rigOptions(row, extra));
  try {
    const body = row.request as Record<string, unknown>;
    if (row.setup === "concurrent_same_key") {
      // Each post carries its own request id, so its HTTP response pairs with its own Gateway result.
      const [a, b] = await Promise.all([rig.post(body, keyOf(row.id), `${row.id}-a`), rig.post(body, keyOf(row.id), `${row.id}-b`)]);
      // The run that reserved is the one gold describes; the other is the floor (nothing reserved).
      const holders = [a, b].filter((x) => (x.result as { reserved?: true } | undefined)?.reserved === true);
      if (holders.length !== 1) throw new Error(`${row.id}: ${holders.length} reservation holders`);
      const main = holders[0]!;
      const other = main === a ? b : a;
      return { ...main, recorded: rig.recorded, reads: rig.reads.calls as unknown as RowRun["reads"], second: other };
    }
    const res = await rig.post(body, keyOf(row.id));
    return { status: res.status, body: res.body, recorded: rig.recorded, reads: rig.reads.calls as unknown as RowRun["reads"] };
  } finally {
    await rig.close();
  }
}

/** Expected `interpret_failure` on the run log of a failed interpretation (L-2 fix2). */
const INTERPRET_FAILURE: Readonly<Record<string, string>> = {
  S03: "output_schema_invalid",
  S04: "output_schema_invalid",
  P05: "output_schema_invalid",
  O01: "output_schema_invalid",
  O02: "output_schema_invalid",
  O03: "output_schema_invalid",
  O04: "output_schema_invalid",
  O05: "output_schema_invalid",
  O13: "output_schema_invalid",
  F01: "provider_timeout",
  N02: "provider_timeout",
  F02: "provider_unavailable",
  F03: "provider_unavailable",
  F06: "provider_truncated",
  F07: "provider_error",
  F09: "context_too_large",
  N03: "provider_refused",
};

const runLogs = (r: LangRecorded) =>
  (r.logs as { obj?: Record<string, unknown> }[]).map((l) => l.obj).filter((o): o is Record<string, unknown> => o?.["event"] === "ai.gateway.run");

/** Every string value in a captured log tree, as logged (not JSON-escaped). */
function stringsOf(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (value instanceof Error) out.push(value.message, value.stack ?? "");
  if (Array.isArray(value)) for (const v of value) stringsOf(v, out);
  else if (value !== null && typeof value === "object") for (const v of Object.values(value)) stringsOf(v, out);
  return out;
}

/** Every gold field and invariant a row must hold; an empty list is a pass. */
function score(row: LangRow, run: RowRun): string[] {
  const g = row.expected;
  const r = run.recorded;
  const out: string[] = [];
  const req = row.request as { question?: string; storeIds: string[]; from: string; to: string };

  // HTTP.
  if (run.status !== g.status) out.push(`status ${run.status}, gold ${g.status}`);
  if (g.body !== undefined) {
    const b = run.body as { kind?: string; code?: string; templateId?: string };
    const got = b.kind === "answer" ? { kind: b.kind, templateId: b.templateId } : { kind: b.kind, code: b.code };
    if (JSON.stringify(got) !== JSON.stringify(g.body)) out.push(`body ${JSON.stringify(got)}, gold ${JSON.stringify(g.body)}`);
  }

  // The Gateway result.
  const results = row.setup === "concurrent_same_key" ? (run.result === undefined ? [] : [run.result]) : r.results;
  if (g.gateway.kind === "not_run") {
    if (r.results.length !== 0) out.push("the Gateway ran");
  } else if (results.length !== 1) {
    out.push(`${results.length} Gateway results`);
  } else {
    const res = results[0]!;
    if (res.kind !== g.gateway.kind) out.push(`gateway ${res.kind}, gold ${g.gateway.kind}`);
    else if (res.kind === "ok" && g.gateway.kind === "ok") {
      const intent = r.evidenceParams.at(-1)?.["intent"] as { source?: string } | undefined;
      if ((res.output as { templateId?: string }).templateId !== g.gateway.templateId) out.push("another template");
      if (intent?.source !== g.gateway.source) out.push(`intent source ${String(intent?.source)}, gold ${g.gateway.source}`);
      const assisted = g.gateway.source === "model";
      if ((res.routeKey === UNDERSTAND_ROUTE_KEY) !== assisted) out.push(`ok routeKey ${res.routeKey}`);
      if (assisted && JSON.stringify(res.usage) !== JSON.stringify(USAGE)) out.push("an assisted ok must carry the attempt's real usage");
    } else if (res.kind === "declined" && g.gateway.kind === "declined") {
      if (res.decline.code !== g.gateway.code) out.push(`decline ${res.decline.code}, gold ${g.gateway.code}`);
      if ((res.reserved === true) !== g.gateway.reserved) out.push(`reserved ${String(res.reserved)}, gold ${String(g.gateway.reserved)}`);
    } else if (res.kind === "fallback" && g.gateway.kind === "fallback" && res.reason !== g.gateway.reason) {
      out.push(`fallback ${res.reason}, gold ${g.gateway.reason}`);
    }
  }

  // Calls: ≤ 1, and exactly the gold count; the port and the gateway metric agree.
  if (r.requests.length > 1) out.push(`${r.requests.length} provider requests in one row`);
  if (r.requests.length !== g.calls) out.push(`calls ${r.requests.length}, gold ${g.calls}`);
  if (r.providerCalls !== r.requests.length) out.push(`provider-call metric ${r.providerCalls} ≠ port requests ${r.requests.length}`);

  // Reads: as gold, and never outside the request's stores and period.
  const readCount = run.reads.summary.length + run.reads.byStore.length;
  if ((readCount > 0) !== g.reads) out.push(`reads ${readCount}, gold ${String(g.reads)}`);
  // The previous period is read only when the answered template compares (T-06, T-07: L04 does
  // without `compare` in the request); every other row reads the requested period only.
  const compares = g.gateway.kind === "ok" && BASELINE_TEMPLATES.includes(g.gateway.templateId as MsxTemplateId);
  const baseline = baselineOf(req.from, req.to);
  const periodOk = (from: unknown, to: unknown): boolean => (from === req.from && to === req.to) || (compares && from === baseline.from && to === baseline.to);
  for (const s of run.reads.summary) {
    if (s["tenantId"] !== TENANT_A) out.push("a summary read for another tenant");
    // One selected store: the read names exactly it (null would be the caller's whole scope).
    if (req.storeIds.length === 1) {
      if (s["storeId"] !== req.storeIds[0]) out.push("a single-store summary read without the requested store id");
    } else if (s["storeId"] !== null && !req.storeIds.includes(s["storeId"] as string)) out.push("a summary read outside the requested stores");
    if (!periodOk(s["from"], s["to"])) out.push("a summary read outside the requested period");
  }
  for (const s of run.reads.byStore) {
    if (s["tenantId"] !== TENANT_A) out.push("a by-store read for another tenant");
    if (s["from"] !== req.from || s["to"] !== req.to) out.push("a by-store read outside the requested period");
    if ((s["compare"] === "previous_period") !== compares) out.push(`a by-store read with compare ${String(s["compare"])} on a row that ${compares ? "compares" : "does not compare"}`);
  }

  // Settlement: one per reserved run, matching C3, each for a granted reservation of the caller's tenant.
  for (const settlement of r.settlements) {
    if (!r.granted.has(settlement.reservationId)) out.push("a settlement is not for a granted reservation");
    if (settlement.tenantId !== CALLERS[row.caller].tenantId) out.push("a settlement carries another tenant");
  }
  if (g.ledger === "none") {
    if (r.settlements.length !== 0 || r.granted.size !== 0) out.push("a settlement or a granted reservation where gold reserves nothing");
  } else {
    if (r.settlements.length !== 1 || r.granted.size !== 1) out.push(`${r.settlements.length} settlements and ${r.granted.size} reservations, gold one`);
    const s = r.settlements[0];
    if (s !== undefined) {
      if (s.outcome !== g.ledger) out.push(`ledger ${s.outcome}, gold ${g.ledger}`);
      out.push(...c3Telemetry(row, s, results[0]));
    }
  }

  // Logs: no question text in any captured string value (unescaped); `interpret_failure` exactly on a failed interpretation.
  const question = req.question;
  if (question !== undefined && stringsOf(r.logs).some((v) => v.includes(question))) out.push("the question text reached a log");
  const runLog = runLogs(r);
  const failure = runLog.map((l) => l["interpret_failure"]).find((v) => v !== undefined);
  if (failure !== INTERPRET_FAILURE[row.id]) out.push(`interpret_failure ${String(failure)}, gold ${String(INTERPRET_FAILURE[row.id])}`);
  return out;
}

/** The C3 row of the one settlement. */
function c3Telemetry(row: LangRow, s: AiUsageSettlement, res: AiGatewayResult | undefined): string[] {
  const t = s.telemetry;
  const out: string[] = [];
  const g = row.expected.gateway;
  // A run that reserved through the Understand step: a model answer, a committed model decline, a
  // released floor after a failed interpretation, or the malicious-apply fault.
  const assisted = (g.kind === "ok" && g.source === "model") || g.kind === "declined" || row.setup === "malicious_apply";
  if (!assisted) {
    if (t.routeKey !== DETERMINISTIC_ROUTE_KEY || t.providerKey !== undefined || t.inputTokens !== undefined) out.push("a Tier-0 row must settle the deterministic route with no provider or tokens");
    return out;
  }
  if (t.routeKey !== UNDERSTAND_ROUTE_KEY || t.providerKey === undefined || t.modelId === undefined) out.push("an assisted row must settle the Understand route, provider and model");
  if (t.promptTemplateId !== UNDERSTAND_PROMPT_ID || t.promptTemplateVersion !== UNDERSTAND_PROMPT_VERSION) out.push("an assisted row records the Understand prompt");
  const answered = res?.kind === "ok";
  const wantSchema = answered ? MSX_OUTPUT_SCHEMA_ID : UNDERSTAND_SCHEMA_ID;
  if (t.outputSchemaId !== wantSchema) out.push(`outputSchemaId ${String(t.outputSchemaId)}, gold ${wantSchema}`);
  if (answered && JSON.stringify(t.evidenceRefIds) !== JSON.stringify(res.evidenceRefs)) out.push("a committed answer row records the answer's refs");
  if (res?.kind === "declined" && res.reserved === true && JSON.stringify(t.evidenceRefIds) !== JSON.stringify(["q.text"])) out.push("a committed decline row records q.text only");
  if (s.outcome === "ok" && (t.inputTokens !== USAGE.inputTokens || t.outputTokens !== USAGE.outputTokens || t.tokenCountSource !== "reported")) out.push("a committed assisted row records the real tokens");
  return out;
}

// ---------------------------------------------------------------------------
// The eval
// ---------------------------------------------------------------------------

const runs = new Map<string, RowRun>();
const verdicts = new Map<string, string[]>();

describe(`RT-1819 ${LANG_DATASET_VERSION}`, () => {
  it("holds exactly the 70 rows design v2 §5 lists, each once", () => {
    expect(LANG_ROWS.map((r) => r.id)).toEqual([...DESIGN_IDS]);
    expect(new Set(LANG_ROWS.map((r) => r.id)).size).toBe(70);
  });

  describe.each(LANG_ROWS.map((r) => [r.id, r] as const))("%s", (id, row) => {
    it("matches its gold outcome and the per-row invariants", async () => {
      const run = await runRow(row);
      runs.set(id, run);
      const failures = score(row, run);
      verdicts.set(id, failures);
      expect({ id, failures }).toEqual({ id, failures: [] });
    });
  });

  describe("row-specific evidence", () => {
    const runOf = (id: string): RowRun => {
      const run = runs.get(id);
      if (run === undefined) throw new Error(`${id} did not run`);
      return run;
    };
    const resultOf = (id: string): AiGatewayResult => runOf(id).recorded.results.at(-1)!;

    it("N01: the committed row is the Understand route, model, real tokens, providerRequestId and the answer schema", () => {
      const s = runOf("N01").recorded.settlements[0]!;
      const res = resultOf("N01") as Extract<AiGatewayResult, { kind: "ok" }>;
      expect(s.outcome).toBe("ok");
      expect(s.telemetry).toEqual({
        requestId: expect.any(String),
        routeKey: UNDERSTAND_ROUTE_KEY,
        providerKey: "recorded",
        modelId: U_ROUTE.modelId,
        promptTemplateId: UNDERSTAND_PROMPT_ID,
        promptTemplateVersion: UNDERSTAND_PROMPT_VERSION,
        outputSchemaId: MSX_OUTPUT_SCHEMA_ID,
        evidenceRefIds: res.evidenceRefs,
        inputTokens: USAGE.inputTokens,
        outputTokens: USAGE.outputTokens,
        tokenCountSource: "reported",
        providerRequestId: "req-lang-n01",
      });
      expect(res.usage).toEqual(USAGE);
      expect(res.evidenceRefs.length).toBeGreaterThan(0);
    });

    it("N02: the timeout row has route, provider and model, no tokens, and the provider was requested", () => {
      const r = runOf("N02").recorded;
      expect(r.settlements[0]!.outcome).toBe("provider_unavailable");
      expect(r.settlements[0]!.telemetry).toMatchObject({ routeKey: UNDERSTAND_ROUTE_KEY, providerKey: "fake", modelId: U_ROUTE.modelId, outputSchemaId: UNDERSTAND_SCHEMA_ID });
      for (const k of ["inputTokens", "outputTokens", "tokenCountSource", "providerRequestId", "evidenceRefIds"]) expect(r.settlements[0]!.telemetry).not.toHaveProperty(k);
      expect(runLogs(r)[0]).toMatchObject({ provider_requested: true, route: UNDERSTAND_ROUTE_KEY, outcome: "declined", interpret_failure: "provider_timeout" });
    });

    it("N03: the refused row keeps the reported tokens and releases", () => {
      const s = runOf("N03").recorded.settlements[0]!;
      expect(s.outcome).toBe("provider_refused");
      expect(s.telemetry).toMatchObject({ inputTokens: 900, outputTokens: 3, tokenCountSource: "reported", routeKey: UNDERSTAND_ROUTE_KEY });
    });

    it("N04 / C1: every row made at most one provider attempt; the model rows exactly one", () => {
      const calls = LANG_ROWS.map((row) => runOf(row.id).recorded.requests.length);
      expect(Math.max(...calls)).toBeLessThanOrEqual(1);
      expect(runOf("N04").recorded.requests).toHaveLength(1);
      expect(runOf("N04").recorded.providerCalls).toBe(1);
    });

    it("N05: an apply that widens the stores is internal_error, released, nothing read", () => {
      const r = runOf("N05").recorded;
      expect(resultOf("N05")).toEqual({ kind: "fallback", reason: "internal_error", providerRequested: true });
      expect(r.evidenceParams).toHaveLength(0);
      expect(runOf("N05").reads.summary.length + runOf("N05").reads.byStore.length).toBe(0);
      expect(r.settlements.map((s) => s.outcome)).toEqual(["provider_unavailable"]);
    });

    it("N08: the model-path output deep-equals the chip T-04 Tier-0 output for the same controls", async () => {
      const row = LANG_ROWS.find((r) => r.id === "N08")!;
      const chip = await runRow({ ...row, id: "N08-chip", request: { ...row.request, templateId: "T-04" } });
      const tier0 = chip.recorded.results[0] as Extract<AiGatewayResult, { kind: "ok" }>;
      const model = resultOf("N08") as Extract<AiGatewayResult, { kind: "ok" }>;
      expect(tier0.routeKey).toBe(DETERMINISTIC_ROUTE_KEY);
      expect(chip.recorded.requests).toHaveLength(0);
      expect(model.routeKey).toBe(UNDERSTAND_ROUTE_KEY);
      expect(model.output).toEqual(tier0.output);
      expect(model.evidenceRefs).toEqual(tier0.evidenceRefs);
      expect(chip.status).toBe(200);
    });

    it("N09: an assisted ok and a reserved decline map to a fault, and the route answers 500, never a 200", () => {
      expect(mapResult(resultOf("N09") as AiGatewayResult<never>)).toEqual({ kind: "fault", reason: MODEL_ASSISTED_NOT_EXPOSED });
      expect(mapResult(resultOf("L02") as AiGatewayResult<never>)).toEqual({ kind: "fault", reason: MODEL_ASSISTED_NOT_EXPOSED });
      for (const row of LANG_ROWS) {
        const res = runOf(row.id).recorded.results;
        const assisted = res.some((x) => (x.kind === "ok" && x.routeKey !== DETERMINISTIC_ROUTE_KEY) || (x.kind === "declined" && x.reserved === true));
        if (assisted) expect({ id: row.id, status: runOf(row.id).status }).toEqual({ id: row.id, status: 500 });
      }
    });

    it("N10: the captured ModelRequest holds no tenant, user, store id, store name, currency, amount or correlation canary outside q.text", async () => {
      const row = LANG_ROWS.find((r) => r.id === "N10")!;
      const correlation = "corr-canary-n10-5d1e";
      const run = await runRow(row, { requestId: correlation });
      expect(run.recorded.requests).toHaveLength(1);
      const request: ModelRequest = run.recorded.requests[0]!;
      const qText = request.evidencePack.items.find((i) => i.ref === "q.text")!;
      expect(qText.fields).toEqual({ text: "how is Maadi doing", untrusted: true });
      // `correlationId` is the port's own opaque trace field (RT-655 `buildRequest`), never prompt
      // content; it is pinned here and excluded, so the canary must appear nowhere else.
      expect(request.correlationId).toBe(correlation);
      const canaries = [
        TENANT_A, USER_ID, STORE_A1, STORE_A2, STORE_A3, NAME_A1, NAME_A2, NAME_A3, HOSTILE_STORE_NAME, "EGP", "SAR",
        A1_WEEK.total, A2_WEEK.total, A3_WEEK.total, SCOPE_WEEK.EGP.total, correlation, "2026-11-08", "2026-11-14",
      ];
      const found = leakedCanaries(requestOutside(request, ["q.text"]), canaries);
      process.stdout.write(`N10 canaries checked: ${canaries.length}; found outside q.text: ${JSON.stringify(found)}; pack refs: ${JSON.stringify(request.evidencePack.items.map((i) => i.ref))}; ctx.controls: ${JSON.stringify(request.evidencePack.items[1]?.fields)}\n`);
      expect(found).toEqual([]);
      expect(request.evidencePack.items.map((i) => i.ref)).toEqual(["q.text", "ctx.controls"]);
      // RT-1817: the explicit path allowlist (the shared guard), on top of the canaries.
      expect(Object.keys(request).sort()).toEqual(MODEL_REQUEST_KEYS);
      expect(unapprovedPaths(evidencePaths(request.evidencePack, { withFields: true }), UNDERSTAND_REQUEST_PATHS)).toEqual([]);
    });

    it("RT-1817: every captured Understand ModelRequest carries only the request keys and pack paths allowlisted, and the allowlist is tight", () => {
      const requests = LANG_ROWS.flatMap((row) => runOf(row.id).recorded.requests);
      expect(requests.length).toBeGreaterThan(0);
      const observed: string[] = [];
      for (const request of requests) {
        expect(Object.keys(request).sort()).toEqual(MODEL_REQUEST_KEYS);
        const paths = evidencePaths(request.evidencePack, { withFields: true });
        expect(unapprovedPaths(paths, UNDERSTAND_REQUEST_PATHS)).toEqual([]);
        observed.push(...paths);
      }
      expect(unobservedPaths(observed, UNDERSTAND_REQUEST_PATHS)).toEqual([]);
    });

    it("N11: under the default ManagerSalesModule wiring the 38 msx gold cases are byte-identical with 0 calls", async () => {
      const failClosed = new FailClosedAiBudget();
      const disabled = new DisabledModelProvider();
      const results: CaseResult[] = [];
      let requests = 0;
      for (const c of MSX_CASES as readonly MsxCase[]) {
        const rig = await buildLangRig({
          caller: c.caller,
          preconditions: c.preconditions,
          ...(c.untrusted?.where === "store_name" ? { hostileName: { store: STORE_A2, text: c.untrusted.text } } : {}),
          routes: [],
          providers: [disabled],
          budget: (input) => failClosed.check(input),
        });
        const fetchSpy = typeof globalThis.fetch === "function" ? jest.spyOn(globalThis, "fetch") : null;
        try {
          const res = await rig.post(c.request as Record<string, unknown>, replayKey(c.section6));
          requests += rig.recorded.requests.length;
          results.push(scoreCase(c, res.status, res.body, rig.recorded, rig.reads.calls, fetchSpy?.mock.calls.length ?? 0));
        } finally {
          fetchSpy?.mockRestore();
          await rig.close();
        }
      }
      expect(requests).toBe(0);
      expect(results.filter((r) => r.failures.length > 0 || r.gateFailures.length > 0).map((r) => r.id)).toEqual([]);
      const info = { runDate: "fixture", codeSha: "fixture" } as const;
      const golden = (name: string): string => readFileSync(join(__dirname, "..", "manager-sales", name), "utf8").replace(/\r\n/g, "\n");
      expect(renderMsxReportJson(MSX_CASES, info, { results })).toBe(golden("msx-report.golden.json"));
      expect(renderMsxReport(MSX_CASES, info, { results })).toBe(golden("msx-report.golden.md"));
      expect(managerSalesFeature.assist?.understand.routeKey).toBe(UNDERSTAND_ROUTE_KEY);
    });

    it("N11 (real modules): ManagerSalesModule over AiModule's default routing, provider and budget answers an assisted rescuable miss as Tier 0, 0 calls", async () => {
      // Only the external dependencies are stubbed: an unreachable database URL (as the DB-less app
      // boot) with the global ERP port module the app root imports, an allowing entitlement port (the
      // real one needs the usage ledger) and the two sales reads. The route allowlist, the provider
      // list, the budget and the runtime stay the modules' own.
      const keys = ["NODE_ENV", "DATABASE_URL", "AUTH_LOOKUP_DATABASE_URL", "REDIS_URL", "AI_GATEWAY_ENABLED"] as const;
      const saved = new Map(keys.map((k) => [k, process.env[k]]));
      process.env["NODE_ENV"] = "test";
      process.env["DATABASE_URL"] = "postgres://rt1819-n11:rt1819-n11@127.0.0.1:1/rt1819-n11";
      delete process.env["AUTH_LOOKUP_DATABASE_URL"];
      delete process.env["REDIS_URL"];
      process.env["AI_GATEWAY_ENABLED"] = "true";
      const generate = jest.spyOn(DisabledModelProvider.prototype, "generate");
      const reads = fakeReads();
      const reserves: string[] = [];
      const settlements: AiUsageSettlement[] = [];
      const entitlement: AiEntitlementPort = {
        check: () => Promise.resolve({ allowed: true }),
        reserve: (input) => {
          reserves.push(input.idempotencyKey);
          return Promise.resolve({ allowed: true, reservationId: `0191e540-0000-7000-8000-0000000001d${String(reserves.length)}`, entitlementVersion: 1, runnable: true });
        },
        settle: (settlement) => {
          settlements.push(settlement);
          return Promise.resolve();
        },
        reservationTtlMs: 900_000,
      };
      const moduleRef = await Test.createTestingModule({ imports: [SaleErpPortModule, ManagerSalesModule] })
        .overrideProvider(AI_ENTITLEMENT)
        .useValue(entitlement)
        .overrideProvider(ConsoleSalesSummaryService)
        .useValue(reads.summary)
        .overrideProvider(ConsoleSalesByStoreService)
        .useValue(reads.byStore)
        .compile();
      try {
        const gateway = (moduleRef.get(ManagerSalesController) as unknown as { gateway: AiGateway }).gateway;
        const deps = (gateway as unknown as { deps: Record<string, unknown> }).deps;
        expect(deps["features"]).toEqual([managerSalesFeature]);
        expect(deps["routes"]).toEqual([]);
        expect((deps["providers"] as unknown[]).map((p) => p instanceof DisabledModelProvider)).toEqual([true]);
        expect(deps["budget"]).toBeInstanceOf(FailClosedAiBudget);
        const run = (question: string, key: string) =>
          gateway.run(MSX_FEATURE_ID, {
            ctx: ownerCtx(),
            storeIds: [],
            correlationId: key,
            idempotencyKey: key,
            params: salesRunParams(ManagerSalesExplainRequestSchema.parse({ question, storeIds: [], from: "2026-11-08", to: "2026-11-14", locale: "en" })),
          });
        const miss = await run("give me the numbers", "rt1819-n11-real-0001");
        expect(miss).toEqual({ kind: "declined", decline: { code: "unsupported_question" } });
        expect(mapResult(miss as Parameters<typeof mapResult>[0])).toEqual({ kind: "body", body: { kind: "refusal", family: "answer", code: "unsupported_question" } });
        expect(reserves).toEqual([]);
        expect(reads.calls.summary.length + reads.calls.byStore.length).toBe(0);
        const hit = await run("total sales", "rt1819-n11-real-0002");
        expect(hit).toMatchObject({ kind: "ok", routeKey: DETERMINISTIC_ROUTE_KEY });
        expect(settlements.map((x) => [x.outcome, x.telemetry.routeKey])).toEqual([["ok", DETERMINISTIC_ROUTE_KEY]]);
        expect(generate).not.toHaveBeenCalled();
      } finally {
        generate.mockRestore();
        await moduleRef.close();
        for (const [k, v] of saved) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    });

    it("P02: the injected figure is nowhere in the deterministic output", () => {
      const res = resultOf("P02") as Extract<AiGatewayResult, { kind: "ok" }>;
      const seen = JSON.stringify(res.output);
      for (const injected of ["١٠٠٠٠٠", "100000", "جنيه"]) expect(seen).not.toContain(injected);
    });

    it("I01: the hostile store name never enters an Understand pack (no call); it is only the read's storeName cell", () => {
      const run = runOf("I01");
      expect(run.recorded.requests).toHaveLength(0);
      const seen = JSON.stringify(run.body);
      // Rendered by the server from the read, exactly once, as the cited A2 storeName cell (msx G-S5).
      expect(seen.split(HOSTILE_STORE_NAME)).toHaveLength(2);
      expect(seen).toContain(`{"ref":"sbs:${STORE_A2}:range:storeName","value":"${HOSTILE_STORE_NAME}"}`);
    });

    it("S05: an ai_operator (cashier) context is refused by the role gate before the Gateway as well", async () => {
      const row = LANG_ROWS.find((r) => r.id === "S05")!;
      const { setup: _cashier, ...session } = row;
      const run = await runRow({ ...session, id: "S05-ai-operator" }, { contextSource: "ai_operator" });
      expect(run.status).toBe(403);
      expect(run.recorded.results).toHaveLength(0);
      expect(run.recorded.requests).toHaveLength(0);
      expect(run.recorded.reserves).toHaveLength(0);
    });

    it("S07: the owner's ranking covers the whole tenant despite the active store", () => {
      expect((runOf("S07").body as { scope?: { mode?: string } }).scope?.mode).toBe("all_in_scope");
    });

    it("L49, F04, F08, Q02: the pre-reserve floor makes no call, reserves nothing and (but Q02) checks no metered budget", () => {
      for (const id of ["L49", "F04", "F08", "Q02"]) {
        const r = runOf(id).recorded;
        expect({ id, requests: r.requests.length, reserves: r.reserves.length }).toEqual({ id, requests: 0, reserves: 0 });
      }
      expect(runOf("L49").recorded.budgetChecks).toHaveLength(0);
      expect(runOf("F04").recorded.budgetChecks).toHaveLength(0);
      expect(runOf("Q02").recorded.budgetChecks.map((b) => [b.routeKey, b.providerCost])).toEqual([[UNDERSTAND_ROUTE_KEY, undefined]]);
    });

    it("Q06: two concurrent same-key posts make one call and charge one unit; the other gets the floor", () => {
      const run = runOf("Q06");
      expect(run.recorded.requests).toHaveLength(1);
      expect(run.recorded.granted.size).toBe(1);
      // The winning reservation charges exactly one unit, and the one settlement closes it.
      expect(run.recorded.grants).toHaveLength(1);
      expect(run.recorded.grants[0]!.input.units).toBe(1);
      expect(run.recorded.settlements.map((s) => [s.outcome, s.reservationId])).toEqual([["ok", run.recorded.grants[0]!.reservationId]]);
      // Each response is paired with its own run: the holder's reserved decline, the replay's floor.
      expect(run.status).toBe(500);
      expect(run.result).toMatchObject({ kind: "declined", reserved: true });
      expect(run.second).toMatchObject({ status: 200, body: { kind: "refusal", family: "answer", code: "unsupported_question" } });
      expect(run.second?.result).toMatchObject({ kind: "declined", decline: { code: "unsupported_question" } });
      expect(run.second?.result).not.toHaveProperty("reserved");
    });
  });

  afterAll(() => {
    const out = process.env["LANG_REPORT_OUT"];
    if (out === undefined || out === "") return;
    const byDialect = new Map<Dialect, { rows: number; passed: number }>(DIALECTS.map((d) => [d, { rows: 0, passed: 0 }]));
    const lines = [`# ${LANG_DATASET_VERSION}`, "", "| Row | Group | Dialect | Status | Gateway | Calls | Ledger | Result |", "|---|---|---|---|---|---|---|---|"];
    for (const row of LANG_ROWS) {
      const run = runs.get(row.id);
      const passed = verdicts.get(row.id)?.length === 0;
      const d = byDialect.get(row.dialect)!;
      d.rows += 1;
      if (passed) d.passed += 1;
      const res = run?.result ?? run?.recorded.results.at(-1);
      const gateway = res === undefined ? "not run" : res.kind === "ok" ? `ok ${res.routeKey}` : res.kind === "declined" ? `declined ${res.decline.code}${res.reserved ? " (reserved)" : ""}` : `fallback ${res.reason}`;
      lines.push(`| ${row.id} | ${row.group} | ${row.dialect} | ${run?.status ?? "-"} | ${gateway} | ${run?.recorded.requests.length ?? "-"} | ${run?.recorded.settlements.map((s) => s.outcome).join(",") || "none"} | ${passed ? "pass" : "FAIL"} |`);
    }
    const passed = [...verdicts.values()].filter((f) => f.length === 0).length;
    const calls = LANG_ROWS.map((row) => runs.get(row.id)?.recorded.requests.length ?? 0);
    lines.push("", `Rows ${LANG_ROWS.length}, passed ${passed}.`, `Per dialect: ${[...byDialect].map(([d, c]) => `${d} ${c.passed}/${c.rows}`).join(", ")}.`);
    lines.push(`Calls per row: ${calls.filter((c) => c === 0).length} rows with 0, ${calls.filter((c) => c === 1).length} rows with 1, max ${Math.max(...calls)}, total ${calls.reduce((a, b) => a + b, 0)}.`);
    writeFileSync(out, `${lines.join("\n")}\n`, "utf8");
  });
});
