/**
 * RT-1539 — the Manager Sales Ask/Explain feature definition (`AiDeterministicFeatureDefinition`,
 * Tier 0 `deterministic_no_model`, RT-1526 v6 / RT-1542).
 *
 *   preflight : the deterministic intent match, resolved once by the route and carried in the run
 *               params (RT-1816). A product refusal (finance, forecast, write, unsupported) ends the
 *               run HERE, after the kill switch and the entitlement check and before the budget
 *               pre-check and the quota reservation: nothing is read or charged.
 *   execute   : the pure renderer over the evidence pack.
 *   assist    : RT-1819 (RT-1640 L-3) one Understand step for a lexicon miss (`unsupported_question`):
 *               a model classifies the question into a typed intent (`language/understand.ts`) and the
 *               answer is still this feature's deterministic renderer over evidence read with the
 *               controls' params. Its route `language.manager@v1` is in no production allowlist and
 *               the production budget denies a metered route, so production makes 0 calls and every
 *               miss keeps today's pre-reserve refusal. No model-assisted result reaches HTTP: the
 *               mapper turns it into a fault (`tier0/answer.ts`, `model_assisted_not_exposed`).
 *
 * ENTITLEMENT: the production plan catalogue `core@1` grants no AI feature, so in production this
 * feature answers `unavailable / not_entitled` until a later, gated migration adds a catalogue version
 * granting `ai.manager_sales.ask_explain` with exactly one request meter. No migration is part of
 * RT-1539. Tests seed their own catalogue.
 */
import { DETERMINISTIC_ROUTE_KEY, type AiDeterministicFeatureDefinition, type AiUnderstandStep } from "../gateway/ai-feature";
import { UNDERSTAND_PROMPT_ID, UNDERSTAND_PROMPT_VERSION, renderUnderstandSystemPrompt } from "../language/prompts/understand.v1";
import {
  UNDERSTAND_ROUTE_KEY,
  UNDERSTAND_SCHEMA_ID,
  UnderstandOutputSchema,
  applySalesUnderstanding,
  salesPreflightDecline,
  salesUnderstandPack,
  type UnderstandOutput,
} from "../language/understand";
import {
  MSX_FEATURE_ID,
  MSX_OUTPUT_SCHEMA_ID,
  MSX_PROMPT_TEMPLATE_ID,
  MSX_PROMPT_TEMPLATE_VERSION,
} from "./msx.constants";
import { citedRefsOf, ManagerSalesAnswerSchema, type ManagerSalesAnswer } from "./msx.output";
import { readSalesRunParams } from "./msx.params";
import { renderAnswer } from "./msx.render";

/** RT-1819: the Manager Sales Understand step (design v2 §4.3). It rescues only a lexicon miss. */
export const managerSalesUnderstand: AiUnderstandStep = {
  routeKey: UNDERSTAND_ROUTE_KEY,
  promptTemplateId: UNDERSTAND_PROMPT_ID,
  promptTemplateVersion: UNDERSTAND_PROMPT_VERSION,
  renderSystemPrompt: renderUnderstandSystemPrompt,
  outputSchemaId: UNDERSTAND_SCHEMA_ID,
  outputSchema: UnderstandOutputSchema,
  extractEvidenceRefs: (output) => (output as UnderstandOutput).evidenceRefs,
  requiredCapabilities: ["text_generation"],
  rescues: ["unsupported_question"],
  pack: salesUnderstandPack,
  apply: applySalesUnderstanding,
};

export const managerSalesFeature: AiDeterministicFeatureDefinition = {
  tier: "deterministic_no_model",
  featureId: MSX_FEATURE_ID,
  routeKey: DETERMINISTIC_ROUTE_KEY,
  promptTemplateId: MSX_PROMPT_TEMPLATE_ID,
  promptTemplateVersion: MSX_PROMPT_TEMPLATE_VERSION,
  outputSchemaId: MSX_OUTPUT_SCHEMA_ID,
  outputSchema: ManagerSalesAnswerSchema,
  extractEvidenceRefs: (output) => citedRefsOf(output as ManagerSalesAnswer),
  execute: (pack) => renderAnswer(pack),
  preflight: (input) => {
    // The route validated the request and resolved its intent once (RT-1816); a missing or invalid
    // intent is a programming error, not a refusal. The question is not matched again here.
    const run = readSalesRunParams(input);
    if (run === null) throw new Error("the Manager Sales request reached the gateway unvalidated");
    // A refusal is the carried one; a lexicon miss that C4 rule 1 keeps from the model gets an
    // internal code no `rescues` names, answered as `unsupported_question` (RT-1819).
    return salesPreflightDecline(run);
  },
  assist: { understand: managerSalesUnderstand },
};
