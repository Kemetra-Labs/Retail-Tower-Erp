/**
 * RT-1819 (RT-1640 slice L-3, design v2 §4.3) — Manager Sales "Understand": the typed intent a
 * model may return for a question the deterministic lexicon missed, the explicit pack it sees, and
 * the monotonic merge back into the run's resolve-once `intent`.
 *
 *   - The model only CLASSIFIES (C2): its output is a closed, strict object with no free text,
 *     number, id, store name or period value. The answer is still rendered deterministically from
 *     evidence read with the CONTROLS' params (`storeIds`, `from`, `to`, `compare`).
 *   - The pack is an explicit typed projection (§4.3): the sanitized question, marked untrusted,
 *     and three control counts. No tenant, user or store id, store name, currency, figure or
 *     correlation id; no whole object is forwarded.
 *   - The merge is monotonic and the floor wins: refuse → that refusal, clarify →
 *     `clarification_required`, no_match → `unsupported_question`; a template is re-validated as a
 *     chip request, takes the T-05→T-04 rule, and must pass the C4 comparator, which never answers
 *     a different period or store than the controls hold.
 *   - C4 rule 1: a lexicon miss whose text already names a period, date or day count the controls
 *     do not hold (`parametersDiffer`) is NOT rescued. Its preflight decline carries the internal
 *     code `MSX_UNSUPPORTED_NOT_RESCUED`, which no `rescues` list names and which the HTTP mapper
 *     answers as the unchanged `unsupported_question` refusal (no call, no reservation).
 *
 * Pure and synchronous. Nothing here logs, and nothing here reads the question beyond projecting it.
 */
import { z } from "zod";

import { MSX_DECLINES, MSX_MATCH_VERSION, MSX_TEMPLATE_IDS, type MsxDecline, type MsxTemplateId } from "../manager-sales/msx.constants";
import { dayCountOf, declinesFor, parametersDiffer } from "../manager-sales/msx.matcher";
import { readSalesRunParams, type MsxIntent } from "../manager-sales/msx.params";
import { ManagerSalesExplainRequestSchema, type ManagerSalesExplainRequest } from "../manager-sales/msx.request";
import type { EvidencePack } from "../ports/model-provider.port";
import { stripBidi } from "./lexicon";

// ---------------------------------------------------------------------------
// Versions and closed vocabularies
// ---------------------------------------------------------------------------

export const UNDERSTAND_SKILL_ID = "manager_sales";
/** The output schema id of the Understand step (the ledger's `outputSchemaId` of a model decline). */
export const UNDERSTAND_SCHEMA_ID = "lang-understand/1";
/** The `interpreterVersion` of an intent the model path resolved. */
export const UNDERSTAND_INTERPRETER_VERSION = `${UNDERSTAND_SCHEMA_ID}+${MSX_MATCH_VERSION}`;
/** The assist route key: an allowlisted MODEL route. Production allowlists none (0 calls). */
export const UNDERSTAND_ROUTE_KEY = "language.manager@v1";

export const Q_TEXT_REF = "q.text";
export const CTX_CONTROLS_REF = "ctx.controls";
/** The longest sanitized question the pack carries (code points); a longer one is never classified. */
export const QUESTION_PACK_MAX = 500;

export const UNDERSTAND_PERIODS = ["none", "today", "yesterday", "this_week", "last_week", "this_month", "last_month", "other"] as const;
export const UNDERSTAND_STORE_MENTIONS = ["none", "all", "one", "several", "named"] as const;
export const UNDERSTAND_COMPARES = ["none", "previous_period"] as const;
/** The pre-read refusals the model may choose. `unsupported_question` is `no_match`, never a refusal. */
export const UNDERSTAND_REFUSALS = ["finance_source_absent", "forecast_not_supported", "write_action_not_supported"] as const;

/** The internal decline of an ambiguous or mismatched interpretation. Not an HTTP refusal code (G-1). */
export const CLARIFICATION_REQUIRED = "clarification_required";
/**
 * C4 rule 1: the internal preflight code of a lexicon miss whose text names a period the controls do
 * not hold. It is in no `rescues` list, so the run ends before the budget and the reservation; the
 * HTTP mapper answers it as `unsupported_question`, exactly as before.
 */
export const MSX_UNSUPPORTED_NOT_RESCUED = "unsupported_question_not_rescued";

type UnderstandDecline =
  | (typeof UNDERSTAND_REFUSALS)[number]
  | typeof CLARIFICATION_REQUIRED
  | "unsupported_question";

// ---------------------------------------------------------------------------
// The intent schema (strict; the Gateway's Zod check is authoritative)
// ---------------------------------------------------------------------------

const Extracted = z
  .object({
    period: z.enum(UNDERSTAND_PERIODS),
    storeMention: z.enum(UNDERSTAND_STORE_MENTIONS),
    compare: z.enum(UNDERSTAND_COMPARES),
  })
  .strict();

export const UnderstandOutputSchema = z
  .object({
    skillId: z.literal(UNDERSTAND_SKILL_ID),
    outcome: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("template"),
          templateId: z.enum(MSX_TEMPLATE_IDS),
          declines: z.array(z.enum(MSX_DECLINES)).max(2),
          extracted: Extracted,
        })
        .strict(),
      z.object({ kind: z.literal("refuse"), code: z.enum(UNDERSTAND_REFUSALS) }).strict(),
      z.object({ kind: z.literal("clarify") }).strict(),
      z.object({ kind: z.literal("no_match") }).strict(),
    ]),
    evidenceRefs: z.tuple([z.literal(Q_TEXT_REF)]),
  })
  .strict();

export type UnderstandOutput = z.infer<typeof UnderstandOutputSchema>;
export type UnderstandExtracted = z.infer<typeof Extracted>;

// ---------------------------------------------------------------------------
// The pack: an explicit typed projection
// ---------------------------------------------------------------------------

const hex = (code: number): string => `\\u{${code.toString(16)}}`;
/** Zero-width space, non-joiner and joiner, word joiner, BOM (built from code points: none sits in the source). */
const ZERO_WIDTH = new RegExp(`[${hex(0x200b)}-${hex(0x200d)}${hex(0x2060)}${hex(0xfeff)}]`, "gu");

/** The question as the model sees it: NFKC, bidi and zero-width characters removed. Never truncated. */
export function sanitizeQuestion(question: string): string {
  return stripBidi(question.normalize("NFKC")).replace(ZERO_WIDTH, "");
}

/**
 * Does the sanitized question fit the pack? NFKC can expand a valid question (one "ﬃ" is three code
 * points), and a cut prefix could drop the words that name a store. A question that does not fit is
 * never classified: C4 rule 1 keeps the floor's decline (fail closed).
 */
export function fitsPack(question: string): boolean {
  return Array.from(sanitizeQuestion(question)).length <= QUESTION_PACK_MAX;
}

/**
 * The Understand pack of a validated request: `q.text` and `ctx.controls`, built field by field.
 * A request with no question has nothing to classify: a programmer error (`internal_error`).
 */
export function understandPack(request: ManagerSalesExplainRequest): EvidencePack {
  if (request.question === undefined) throw new Error("the Understand step needs a question");
  if (!fitsPack(request.question)) throw new Error("the Understand step got a question longer than the pack holds");
  return {
    items: [
      { ref: Q_TEXT_REF, fields: { text: sanitizeQuestion(request.question), untrusted: true } },
      {
        ref: CTX_CONTROLS_REF,
        fields: {
          dayCount: dayCountOf(request.from, request.to),
          storeCount: request.storeIds.length,
          compare: request.compare ?? "none",
        },
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// C4: rescue eligibility and the comparator
// ---------------------------------------------------------------------------

/**
 * C4 rule 1: may a lexicon miss be rescued at all? Only a question whose text names no period, date
 * or day count the controls do not hold, and that fits the pack whole after sanitizing. Anything else
 * keeps the pre-reserve `unsupported_question`.
 */
export function isRescuable(request: ManagerSalesExplainRequest): boolean {
  return request.question !== undefined && fitsPack(request.question) && !parametersDiffer(request.question, request.from, request.to);
}

function storeMentionMatches(mention: UnderstandExtracted["storeMention"], storeCount: number): boolean {
  switch (mention) {
    case "none":
      return true;
    case "all":
      return storeCount === 0;
    case "one":
      return storeCount === 1;
    case "several":
      return storeCount >= 2;
    case "named":
      return false;
  }
}

/**
 * C4 rules 2-3: the model's reading of the question agrees with the controls. Any period word
 * (position-dependent periods have no verified business-date anchor, R-4), any named store, a store
 * mention the selected count does not hold, or a comparison the controls do not ask for, is false:
 * the run never answers a different period or store than requested.
 */
export function extractedMatchesControls(
  extracted: UnderstandExtracted,
  controls: Pick<ManagerSalesExplainRequest, "storeIds" | "compare">,
): boolean {
  return (
    extracted.period === "none" &&
    storeMentionMatches(extracted.storeMention, controls.storeIds.length) &&
    extracted.compare === (controls.compare ?? "none")
  );
}

/**
 * The templates whose evidence always reads the previous-period baseline (`msx.evidence.ts`
 * `readPlanOf`: `compared` is true for T-06 and T-07 whatever `request.compare` holds); every other
 * template reads and renders the selected range only.
 */
export const BASELINE_TEMPLATES: readonly MsxTemplateId[] = ["T-06", "T-07"];

/**
 * The comparison a template's answer actually makes. C4 needs it to equal the controls' comparison:
 * a baseline template needs controls that ask for the previous period (review N1), and a template
 * that cannot compare is refused when the controls ask for one (it would silently drop it).
 */
export function templateCompare(templateId: MsxTemplateId): UnderstandExtracted["compare"] {
  return BASELINE_TEMPLATES.includes(templateId) ? "previous_period" : "none";
}

// ---------------------------------------------------------------------------
// The merge
// ---------------------------------------------------------------------------

type TemplateIntent = Extract<MsxIntent, { kind: "template" }>;

export type Merged = { readonly intent: TemplateIntent } | { readonly decline: UnderstandDecline };

const CLARIFY: Merged = { decline: CLARIFICATION_REQUIRED };

/** Floor ∪ model declines, in the closed vocabulary's order (deterministic, no duplicate). */
function unionDeclines(floor: readonly MsxDecline[], model: readonly MsxDecline[]): MsxDecline[] {
  const all = new Set<MsxDecline>([...floor, ...model]);
  return MSX_DECLINES.filter((d) => all.has(d));
}

/**
 * Monotonic: the deterministic floor always wins. Only the rescuable floor (`unsupported_question`
 * on a rescuable question) can become a model intent; any other floor is returned unchanged.
 */
export function mergeInterpretation(floor: MsxIntent, model: UnderstandOutput, request: ManagerSalesExplainRequest): Merged {
  if (floor.kind === "template") return { intent: floor };
  if (floor.code !== "unsupported_question") return { decline: floor.code };
  if (!isRescuable(request)) return { decline: "unsupported_question" };

  const outcome = model.outcome;
  switch (outcome.kind) {
    case "refuse":
      return { decline: outcome.code };
    case "clarify":
      return CLARIFY;
    case "no_match":
      return { decline: "unsupported_question" };
    case "template":
      return mergeTemplate(outcome, request);
  }
}

function mergeTemplate(outcome: Extract<UnderstandOutput["outcome"], { kind: "template" }>, request: ManagerSalesExplainRequest): Merged {
  // 1. The model's template must be a valid chip for these controls (a by-store template needs a currency).
  if (!ManagerSalesExplainRequestSchema.safeParse({ ...request, templateId: outcome.templateId }).success) return CLARIFY;
  // 2. The existing T-05→T-04 rule: comparing fewer than two selected stores is the ranking of the scope.
  const templateId: MsxTemplateId = outcome.templateId === "T-05" && request.storeIds.length < 2 ? "T-04" : outcome.templateId;
  // 3. C4: never a different period, store or comparison than the controls hold. The comparison
  //    checked is the one the template makes: a question asking to compare needs a template that
  //    compares, and the template's comparison must be the controls' (a baseline template implies it).
  const compare = templateCompare(templateId);
  if (outcome.extracted.compare === "previous_period" && compare !== "previous_period") return CLARIFY;
  if (!extractedMatchesControls({ ...outcome.extracted, compare }, request)) return CLARIFY;
  return {
    intent: {
      kind: "template",
      templateId,
      declined: unionDeclines(declinesFor(templateId, request.question), outcome.declines),
      parametersFromControlsOnly: false,
      source: "model",
      interpreterVersion: UNDERSTAND_INTERPRETER_VERSION,
    },
  };
}

// ---------------------------------------------------------------------------
// The step hooks over the run params (the Gateway hands frozen copies)
// ---------------------------------------------------------------------------

function runOf(params: Readonly<Record<string, unknown>>): { readonly request: ManagerSalesExplainRequest; readonly intent: MsxIntent } {
  const run = readSalesRunParams(params);
  if (run === null) throw new Error("the Manager Sales run params reached the Understand step unvalidated");
  return run;
}

/** `assist.understand.pack`: the typed projection of the validated request. */
export function salesUnderstandPack(params: Readonly<Record<string, unknown>>): EvidencePack {
  return understandPack(runOf(params).request);
}

/**
 * `assist.understand.apply`: merge the validated output into the run's `intent` (the only key that
 * changes), or decline. An output that is not the strict schema is a programmer error here: the
 * Gateway validated it before calling.
 */
export function applySalesUnderstanding(
  params: Readonly<Record<string, unknown>>,
  output: unknown,
): { readonly params: Readonly<Record<string, unknown>> } | { readonly decline: { readonly code: string } } {
  const run = runOf(params);
  const parsed = UnderstandOutputSchema.safeParse(output);
  if (!parsed.success) throw new Error("the Understand output reached apply unvalidated");
  const merged = mergeInterpretation(run.intent, parsed.data, run.request);
  return "decline" in merged ? { decline: { code: merged.decline } } : { params: { ...params, intent: merged.intent } };
}

/**
 * The preflight decline of a run: the carried intent's refusal, except that a lexicon miss which C4
 * rule 1 does not let the model rescue gets `MSX_UNSUPPORTED_NOT_RESCUED` (answered as
 * `unsupported_question` by the HTTP mapper). Null: the floor answers.
 */
export function salesPreflightDecline(run: { readonly request: ManagerSalesExplainRequest; readonly intent: MsxIntent }): { readonly code: string } | null {
  if (run.intent.kind !== "refusal") return null;
  if (run.intent.code === "unsupported_question" && !isRescuable(run.request)) return { code: MSX_UNSUPPORTED_NOT_RESCUED };
  return { code: run.intent.code };
}
