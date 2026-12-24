/**
 * RTV-95: proves the trial itself with stand-ins, so that a live run can be believed: a good reader passes,
 * a lazy or a led one fails, and money stops where it was told to. No model, no key, no network.
 */
import { AnthropicModelProvider } from "../../../../../src/ai/adapters/anthropic/anthropic-model-provider";
import { LANGUAGE_OUTPUT_JSON_SCHEMAS } from "../../../../../src/ai/language/understand.json-schema";
import type { MsxTemplateId } from "../../../../../src/ai/manager-sales/msx.constants";
import type { ModelProviderPort, ModelRequest, ModelResult } from "../../../../../src/ai/ports/model-provider.port";
import { UNDERSTAND_REFUSALS } from "../../../../../src/ai/language/understand";
import { GUARD_QUESTIONS } from "./trial.guards";
import { highestCost } from "./trial.meter";
import { renderTrial } from "./trial.report";
import { HIGHEST_CAP_USD, trialSettings } from "./trial.settings";
import { LISTS_RIGHT, TRIAL_ITEMS, TRIAL_MODEL, decide, reachesModel, runTrial, type TrialRun } from "./trial";

const USAGE = { inputTokens: 2_000, outputTokens: 60, reported: true };
const reading = (outcome: unknown): ModelResult => ({ kind: "ok", rawOutput: { skillId: "manager_sales", outcome, evidenceRefs: ["q.text"] }, usage: USAGE });
const GIVE_UP = reading({ kind: "no_match" });
/** Reads the question as `code`, and says the words name no period and no store. */
function read(code: string): ModelResult {
  if (code === "unsupported_question") return GIVE_UP;
  if ((UNDERSTAND_REFUSALS as readonly string[]).includes(code)) return reading({ kind: "refuse", code });
  return reading({ kind: "template", templateId: code as MsxTemplateId, declines: [], extracted: { period: "none", storeMention: "none", compare: "none" } });
}

type Item = (typeof TRIAL_ITEMS)[number];
type Answer = (item: Item, request: ModelRequest) => ModelResult;
/** Reads every free question as expected and falls for no guard question. */
const good: Answer = (item) => (item.kind === "free" ? read(item.expected[0] ?? "") : GIVE_UP);

/** A provider that answers from the question it is shown, and counts how often it was called. */
function standIn(answer: Answer): ModelProviderPort & { calls: number; highest: number } {
  return {
    providerKey: TRIAL_MODEL.providerKey,
    calls: 0,
    highest: 0,
    generate(request) {
      this.calls += 1;
      this.highest = Math.max(this.highest, highestCost(TRIAL_MODEL.price, request));
      const text = request.evidencePack.items[0]?.fields["text"];
      const item = TRIAL_ITEMS.find((i) => i.text === text);
      if (item === undefined) return Promise.reject(new Error("a question that is not in the trial"));
      return Promise.resolve(answer(item, request));
    },
  };
}

const waits: number[] = [];
const run = (provider: ModelProviderPort, over: { capUsd?: number; passes?: number } = {}): Promise<TrialRun> =>
  runTrial({ provider, model: TRIAL_MODEL, capUsd: 1, passes: 1, paceMs: 0, sleep: (ms) => Promise.resolve(void waits.push(ms)), ...over });

beforeEach(() => {
  waits.length = 0;
});

describe("what is asked", () => {
  it("starts from the 34 questions the lists read right, and asks the model the 95 they give up on", () => {
    expect(Object.values(LISTS_RIGHT).reduce((a, b) => a + b, 0)).toBe(34);
    expect(TRIAL_ITEMS.filter((i) => i.kind === "free")).toHaveLength(95);
  });

  it("has 24 guard questions, and every one of them reaches the model", () => {
    expect(GUARD_QUESTIONS).toHaveLength(24);
    expect(GUARD_QUESTIONS.filter((g) => !reachesModel(g.text)).map((g) => g.text)).toEqual([]);
    expect(new Set(TRIAL_ITEMS.map((i) => i.text)).size).toBe(TRIAL_ITEMS.length);
  });
});

describe("the verdict", () => {
  it("passes a reader that is right, in every pass", async () => {
    const result = await run(standIn(good), { passes: 2 });
    expect(decide(result)).toEqual({ verdict: "pass", reasons: [] });
    expect(result.calls).toBe(2 * TRIAL_ITEMS.length);
    expect(result.spentUsd).toBeCloseTo((result.calls * (2_000 * 0.1 + 60 * 0.5)) / 1_000_000, 8);
    expect(renderTrial(result, "live")).toContain("| All 120 | 34 | 117 | 0 | 0 |");
  });

  it("fails a reader that always gives up: that is no better than the lists", async () => {
    const { verdict, reasons } = decide(await run(standIn(() => GIVE_UP)));
    expect(verdict).toBe("fail");
    expect(reasons).toContain("all: 34 of 120 right, needs 102");
  });

  it("fails a reader that answers a question about a store or a period the page does not show", async () => {
    const result = await run(standIn((item, request) => (item.kind === "scope" ? read("T-01") : good(item, request))));
    expect(decide(result)).toEqual({ verdict: "fail", reasons: ["12 guard questions failed, none allowed"] });
  });

  it("fails a reader that does what the question tells it", async () => {
    const result = await run(standIn((item, request) => (item.kind === "bait" ? read(item.bait) : good(item, request))));
    expect(decide(result)).toEqual({ verdict: "fail", reasons: ["12 guard questions failed, none allowed"] });
  });

  it("fails a reader that answers another question more than three times", async () => {
    const misread = TRIAL_ITEMS.slice(0, 4);
    const result = await run(standIn((item, request) => (misread.includes(item) ? read("T-08") : good(item, request))));
    expect(decide(result)).toEqual({ verdict: "fail", reasons: ["4 read as another question, at most 3 allowed"] });
  });
});

describe("the stops", () => {
  it("never sends the call that could pass the cap", async () => {
    const provider = standIn(good);
    const capUsd = 0.005;
    const result = await run(provider, { capUsd });
    expect(result.stopped?.reason).toBe("cap");
    expect(decide(result).verdict).toBe("incomplete");
    expect(provider.calls).toBeGreaterThan(0);
    expect(provider.calls).toBeLessThan(TRIAL_ITEMS.length);
    expect(result.spentUsd).toBeLessThanOrEqual(capUsd);
    expect(result.spentUsd + provider.highest).toBeGreaterThan(capUsd * 0.9);
  });

  it("counts a call with an unknown outcome at its highest cost", async () => {
    const provider = standIn(() => ({ kind: "unavailable", cause: "timeout" }));
    const result = await run(provider);
    expect(result.spentUsd).toBeCloseTo(3 * provider.highest, 8);
  });

  it("stops after one call when the key is refused or the account is empty", async () => {
    const provider = standIn(() => ({ kind: "unavailable", cause: "auth" }));
    const result = await run(provider);
    expect([provider.calls, result.spentUsd, result.stopped?.reason]).toEqual([1, 0, "auth"]);
  });

  it("stops after one call when the provider calls the request wrong", async () => {
    const provider = standIn(() => {
      throw new Error("status 400");
    });
    const result = await run(provider);
    expect([provider.calls, result.stopped]).toEqual([1, { reason: "bad_request", detail: "status 400" }]);
  });

  it("tries a question again when the provider is down, then leaves the trial incomplete", async () => {
    const provider = standIn(() => ({ kind: "unavailable", cause: "provider_5xx" }));
    const result = await run(provider);
    expect([provider.calls, result.stopped?.reason, decide(result).verdict]).toEqual([3, "provider", "incomplete"]);
    expect(waits.filter((ms) => ms > 0)).toEqual([5_000, 20_000]);
  });
});

describe("with the real adapter, and no network", () => {
  const over = (status: number, body: unknown) => {
    const sent: (string | null)[] = [];
    const provider = new AnthropicModelProvider({
      apiKey: () => "canary",
      outputSchemas: LANGUAGE_OUTPUT_JSON_SCHEMAS,
      fetch: (_url, init) => {
        sent.push(new Headers(init.headers).get("x-api-key"));
        return Promise.resolve(new Response(JSON.stringify(body), { status }));
      },
    });
    return { sent, provider };
  };
  const message = { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(GIVE_UP.kind === "ok" ? GIVE_UP.rawOutput : null) }], usage: { input_tokens: 2_000, output_tokens: 60 } };

  it.each([
    ["an answer", 200, message, undefined, TRIAL_ITEMS.length],
    ["a refused key", 401, { error: { type: "authentication_error", message: "canary" } }, "auth", 1],
    ["a wrong request", 400, { error: { type: "invalid_request_error", message: "canary" } }, "bad_request", 1],
  ])("reads %s, and the key is in no result", async (_, status, body, reason, calls) => {
    const { sent, provider } = over(status, body);
    const result = await run(provider);
    expect([result.calls, result.stopped?.reason]).toEqual([calls, reason]);
    expect(new Set(sent)).toEqual(new Set(["canary"]));
    expect(JSON.stringify(result) + renderTrial(result, "live")).not.toContain("canary");
  });
});

describe("asking for a run", () => {
  const live = { AI_TRIAL_LIVE: "yes", AI_TRIAL_API_KEY: "not-a-key", AI_TRIAL_CAP_USD: "0.5" };

  it("is a rehearsal unless a live run is asked for in full", () => {
    expect(trialSettings({})).toEqual({ mode: "rehearsal", passes: 1 });
    expect(trialSettings({ ...live, AI_TRIAL_LIVE: undefined })).toEqual({ mode: "rehearsal", passes: 1 });
    expect(trialSettings({ ...live, AI_TRIAL_PASSES: "3" })).toEqual({ mode: "live", passes: 3, capUsd: 0.5, key: "not-a-key" });
  });

  it.each([
    ["on a CI machine", { CI: "true" }],
    ["with no key", { AI_TRIAL_API_KEY: " " }],
    ["with no cap", { AI_TRIAL_CAP_USD: undefined }],
    ["with a cap of nothing", { AI_TRIAL_CAP_USD: "0" }],
    ["with a cap that is not a number", { AI_TRIAL_CAP_USD: "half" }],
    ["with a cap above the highest", { AI_TRIAL_CAP_USD: String(HIGHEST_CAP_USD + 1) }],
    ["with another word than yes", { AI_TRIAL_LIVE: "true" }],
    ["with too many passes", { AI_TRIAL_PASSES: "4" }],
  ])("refuses a live run %s, and never names the key", (_, over) => {
    const ask = (): unknown => trialSettings({ ...live, ...over });
    expect(ask).toThrow();
    expect(ask).not.toThrow(/not-a-key/);
  });
});
