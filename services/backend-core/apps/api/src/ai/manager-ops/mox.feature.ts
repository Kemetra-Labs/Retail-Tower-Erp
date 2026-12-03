/**
 * RT-1667 — the Manager Ops Ask/Explain feature definition (`AiDeterministicFeatureDefinition`,
 * Tier 0 `deterministic_no_model`), registered exactly as Manager Sales (`msx.feature.ts`).
 *
 *   preflight : the deterministic intent match. A product refusal (write, personal data, forecast,
 *               unsupported, a sale template without a sale) ends the run HERE, after the kill switch
 *               and the entitlement check and before the budget pre-check and the quota reservation:
 *               nothing is read or charged.
 *   execute   : the pure renderer over the evidence pack.
 *
 * ENTITLEMENT: the production plan catalogue `core@1` grants no AI feature, so in production this
 * feature answers `unavailable / not_entitled` until a later, gated migration grants
 * `ai.manager_ops.ask_explain`. No migration and no catalogue grant are part of RT-1667.
 */
import { DETERMINISTIC_ROUTE_KEY, type AiDeterministicFeatureDefinition } from "../gateway/ai-feature";
import { MOX_FEATURE_ID, MOX_OUTPUT_SCHEMA_ID, MOX_PROMPT_TEMPLATE_ID, MOX_PROMPT_TEMPLATE_VERSION } from "./mox.constants";
import { matchOpsRequest } from "./mox.matcher";
import { citedRefsOf, ManagerOpsAnswerSchema, type ManagerOpsAnswer } from "./mox.output";
import { renderOpsAnswer } from "./mox.render";
import { ManagerOpsExplainRequestSchema } from "./mox.request";

export const managerOpsFeature: AiDeterministicFeatureDefinition = {
  tier: "deterministic_no_model",
  featureId: MOX_FEATURE_ID,
  routeKey: DETERMINISTIC_ROUTE_KEY,
  promptTemplateId: MOX_PROMPT_TEMPLATE_ID,
  promptTemplateVersion: MOX_PROMPT_TEMPLATE_VERSION,
  outputSchemaId: MOX_OUTPUT_SCHEMA_ID,
  outputSchema: ManagerOpsAnswerSchema,
  extractEvidenceRefs: (output) => citedRefsOf(output as ManagerOpsAnswer),
  execute: (pack) => renderOpsAnswer(pack),
  preflight: (input) => {
    const parsed = ManagerOpsExplainRequestSchema.safeParse(input);
    // The route validated the request; anything else is a programming error, not a refusal.
    if (!parsed.success) throw new Error("the Manager Ops request reached the gateway unvalidated");
    const request = parsed.data;
    const outcome = matchOpsRequest({
      ...(request.templateId === undefined ? {} : { templateId: request.templateId }),
      ...(request.question === undefined ? {} : { question: request.question }),
      hasSaleRef: request.saleRef !== undefined,
    });
    return outcome.kind === "refusal" ? { code: outcome.code } : null;
  },
};
