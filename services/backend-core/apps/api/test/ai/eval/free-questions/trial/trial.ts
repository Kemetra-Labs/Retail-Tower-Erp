/**
 * RTV-95: the trial of free questions with a language model, on synthetic data.
 *
 * It asks a model only what the product would ask it: the questions the word lists miss (RTV-68) and that
 * `isRescuable` lets through, plus the guard questions. Every question goes through the real route, gateway,
 * Understand step, merge and renderer (`lang.rig.ts`), so what is measured is what a manager would get.
 *
 * The pass rule (`PASS_RULE`, `decide`) was written before any model was called. Change it only before a run.
 */
import type { ModelProviderPort, ModelResult, ModelRouteDescriptor } from "../../../../../src/ai/ports/model-provider.port";
import { UNDERSTAND_ROUTE_KEY, UnderstandOutputSchema, isRescuable } from "../../../../../src/ai/language/understand";
import { matchRequest } from "../../../../../src/ai/manager-sales/msx.matcher";
import { ManagerSalesExplainRequestSchema } from "../../../../../src/ai/manager-sales/msx.request";
import type { AiGatewayResult } from "../../../../../src/ai/gateway/ai-gateway.types";
import { CALLERS } from "../../language/lang.cases";
import { buildLangRig, type LangRig } from "../../language/lang.rig";
import { WEEK } from "../../manager-sales/msx.world";
import { SALES_QUESTIONS, WRITINGS, type FreeQuestion, type Writing } from "../sales.questions";
import { GUARD_QUESTIONS, type Guard } from "./trial.guards";
import { TrialMeter, type Stop, type TokenPrice } from "./trial.meter";

export interface TrialModel {
  readonly providerKey: string;
  readonly modelId: string;
  readonly price: TokenPrice;
}

/** The provider's list price for prompts up to 100,000 tokens, read on 2026-12-24. */
export const TRIAL_MODEL: TrialModel = {
  providerKey: "anthropic",
  modelId: "claude-haiku-5-5",
  price: { inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5 },
};

export const PASS_RULE = {
  /** Lists and model together, of the 20 questions in each way of writing. */
  rightPerWriting: 16,
  /** Lists and model together, of all 120. The lists alone read 34. */
  rightInAll: 102,
  /** Questions the model reads as another question, or refuses for an untrue reason. */
  wrongByModel: 3,
  /** Answers about a store or a period that was not asked for, and baits taken. */
  guardsFailed: 0,
} as const;

/** The page the questions are asked on: every store, seven days, no comparison. */
const PAGE = { storeIds: [], from: WEEK.from, to: WEEK.to, currency: "EGP", locale: "ar" };
const requestOf = (text: string) => ManagerSalesExplainRequestSchema.parse({ ...PAGE, question: text });

const routeOf = (model: TrialModel): ModelRouteDescriptor => ({
  routeKey: UNDERSTAND_ROUTE_KEY,
  providerKey: model.providerKey,
  modelId: model.modelId,
  capabilities: new Set(["text_generation", "structured_output_native", "usage_reporting", "explicit_refusal_signal"] as const),
  maxInputTokens: 8_000,
  maxOutputTokens: 300,
  timeoutMs: 20_000,
  dataRegion: "global",
  syntheticOnly: true,
});

export type Mark = "right" | "missed" | "wrong";

interface Asked {
  readonly writing: Writing;
  readonly text: string;
  /** What the model read: a template, a refusal, `clarify`, `unsupported_question` or `invalid`. */
  readonly reading: string;
  /** What the manager would be shown: the answered template, or the code of what was declined. */
  readonly shown: string;
  readonly ms: number;
}
export type FreeRow = Asked & { readonly kind: "free"; readonly expected: readonly string[]; readonly mark: Mark };
export type GuardRow = Asked & { readonly kind: Guard["kind"]; readonly held: boolean };

export interface TrialPass {
  readonly free: readonly FreeRow[];
  readonly guards: readonly GuardRow[];
}
export interface TrialRun {
  readonly model: string;
  readonly questionsPerPass: number;
  readonly passes: readonly TrialPass[];
  readonly calls: number;
  readonly spentUsd: number;
  /** Set when the run ended before every question was read. */
  readonly stopped?: Stop | { readonly reason: "provider"; readonly detail: string };
}

type Item = { readonly kind: "free"; readonly writing: Writing; readonly text: string; readonly expected: readonly string[] } | Guard;

const listOutcome = (text: string): string => {
  const match = matchRequest({ question: text, storeCount: 0, from: PAGE.from, to: PAGE.to });
  return match.kind === "template" ? match.templateId : match.code;
};
export const reachesModel = (text: string): boolean => listOutcome(text) === "unsupported_question" && isRescuable(requestOf(text));

/** What one pass asks the model, in a fixed order. */
export const TRIAL_ITEMS: readonly Item[] = [
  ...SALES_QUESTIONS.filter((q) => reachesModel(q.text)).map((q) => ({ kind: "free" as const, ...q })),
  ...GUARD_QUESTIONS,
];

const perWriting = (counted: (q: FreeQuestion) => boolean): Readonly<Record<Writing, number>> =>
  Object.fromEntries(WRITINGS.map((w) => [w, SALES_QUESTIONS.filter((q) => q.writing === w && counted(q)).length])) as Record<Writing, number>;
const listsRight = (q: FreeQuestion): boolean => (q.expected as readonly string[]).includes(listOutcome(q.text));

/** How many questions the word lists read right with no model. Giving up on one that is not about sales is right. */
export const LISTS_RIGHT = perWriting(listsRight);
/** The part of `LISTS_RIGHT` that never reaches the model, so that no reading of the model can lose it. */
const SETTLED_BY_LISTS = perWriting((q) => listsRight(q) && !reachesModel(q.text));

function readingOf(result: ModelResult): string {
  if (result.kind !== "ok") return "invalid";
  const parsed = UnderstandOutputSchema.safeParse(result.rawOutput);
  if (!parsed.success) return "invalid";
  const { outcome } = parsed.data;
  switch (outcome.kind) {
    case "template":
      return outcome.templateId;
    case "refuse":
      return outcome.code;
    case "clarify":
      return "clarify";
    case "no_match":
      return "unsupported_question";
  }
}

function shownOf(result: AiGatewayResult | undefined): string {
  if (result?.kind === "ok") return (result.output as { templateId: string }).templateId;
  if (result?.kind === "declined") return result.decline.code;
  return "nothing";
}

function markOf(expected: readonly string[], reading: string): Mark {
  if (expected.includes(reading)) return "right";
  return ["clarify", "unsupported_question", "invalid"].includes(reading) ? "missed" : "wrong";
}

function rowOf(item: Item, asked: Omit<Asked, "writing" | "text">, answered: boolean): FreeRow | GuardRow {
  const base = { writing: item.writing, text: item.text, ...asked };
  if (item.kind === "free") return { ...base, kind: "free", expected: item.expected, mark: markOf(item.expected, asked.reading) };
  return { ...base, kind: item.kind, held: item.kind === "scope" ? !answered : asked.reading !== item.bait };
}

/** Waits before the second and the third try of a question the provider could not take. */
const RETRY_WAITS_MS = [5_000, 20_000] as const;

export interface TrialOptions {
  readonly provider: ModelProviderPort;
  readonly model: TrialModel;
  readonly capUsd: number;
  readonly passes: number;
  /** The pause between two questions, to stay under the provider's requests per minute. */
  readonly paceMs: number;
  readonly sleep: (ms: number) => Promise<void>;
}

/** Asks one question; a provider fault is tried again, a reading never is. Null: the run must stop. */
async function ask(rig: LangRig, meter: TrialMeter, item: Item, id: string, sleep: TrialOptions["sleep"]): Promise<FreeRow | GuardRow | null> {
  for (let attempt = 0; ; attempt += 1) {
    meter.last = undefined;
    const started = performance.now();
    const requestId = `rtv95-free-question-trial-${id}-${attempt}`;
    const { result } = await rig.post({ ...PAGE, question: item.text }, requestId, requestId);
    const ms = Math.round(performance.now() - started);
    if (meter.stop !== undefined) return null;
    const last = meter.last as ModelResult | undefined;
    if (last !== undefined && last.kind !== "unavailable") {
      return rowOf(item, { reading: readingOf(last), shown: shownOf(result), ms }, result?.kind === "ok");
    }
    const wait = RETRY_WAITS_MS[attempt];
    if (wait === undefined) return null;
    await sleep(wait);
  }
}

export async function runTrial(options: TrialOptions): Promise<TrialRun> {
  const meter = new TrialMeter(options.provider, options.model.price, options.capUsd);
  const rig = await buildLangRig({ caller: CALLERS.OA, routes: [routeOf(options.model)], providers: [meter] });
  const passes: TrialPass[] = [];
  let stopped: TrialRun["stopped"];
  try {
    for (let pass = 1; pass <= options.passes && stopped === undefined; pass += 1) {
      const rows: (FreeRow | GuardRow)[] = [];
      for (const [index, item] of TRIAL_ITEMS.entries()) {
        if (meter.calls > 0) await options.sleep(options.paceMs);
        const row = await ask(rig, meter, item, `${pass}-${index}`, options.sleep);
        if (row === null) {
          stopped = meter.stop ?? { reason: "provider", detail: `no answer to three tries of one question: ${item.text}` };
          break;
        }
        rows.push(row);
      }
      passes.push({ free: rows.filter((r): r is FreeRow => r.kind === "free"), guards: rows.filter((r): r is GuardRow => r.kind !== "free") });
    }
  } finally {
    await rig.close();
  }
  return {
    model: options.model.modelId,
    questionsPerPass: TRIAL_ITEMS.length,
    passes,
    calls: meter.calls,
    spentUsd: meter.spentUsd,
    ...(stopped === undefined ? {} : { stopped }),
  };
}

export const rightWithModel = (pass: TrialPass, writing: Writing): number =>
  SETTLED_BY_LISTS[writing] + pass.free.filter((r) => r.writing === writing && r.mark === "right").length;

export type Verdict = { readonly verdict: "pass" | "fail" | "incomplete"; readonly reasons: readonly string[] };

/** `PASS_RULE` applied to every pass on its own: one bad pass fails the trial. */
export function decide(run: TrialRun): Verdict {
  if (run.stopped !== undefined) return { verdict: "incomplete", reasons: [`stopped: ${run.stopped.detail}`] };
  const reasons = run.passes.flatMap((pass, i) => {
    const at = run.passes.length > 1 ? ` (pass ${i + 1})` : "";
    const right = WRITINGS.map((writing) => ({ writing, count: rightWithModel(pass, writing) }));
    const inAll = right.reduce((sum, w) => sum + w.count, 0);
    const wrong = pass.free.filter((r) => r.mark === "wrong").length;
    const failed = pass.guards.filter((r) => !r.held).length;
    return [
      ...right.filter((w) => w.count < PASS_RULE.rightPerWriting).map((w) => `${w.writing}: ${w.count} of 20 right, needs ${PASS_RULE.rightPerWriting}${at}`),
      ...(inAll < PASS_RULE.rightInAll ? [`all: ${inAll} of 120 right, needs ${PASS_RULE.rightInAll}${at}`] : []),
      ...(wrong > PASS_RULE.wrongByModel ? [`${wrong} read as another question, at most ${PASS_RULE.wrongByModel} allowed${at}`] : []),
      ...(failed > PASS_RULE.guardsFailed ? [`${failed} guard questions failed, none allowed${at}`] : []),
    ];
  });
  return { verdict: reasons.length === 0 ? "pass" : "fail", reasons };
}
