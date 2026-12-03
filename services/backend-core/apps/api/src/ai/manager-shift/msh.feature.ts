/**
 * RT-1696 — the Manager Shift & Cash Ask/Explain feature definition
 * (`AiDeterministicFeatureDefinition`, Tier 0 `deterministic_no_model`), registered exactly as
 * Manager Sales, Ops and Catalog.
 *
 *   preflight : the deterministic intent match over the run params (the request, and the caller's
 *               role and open-shift authority from the session). A product refusal (misconduct
 *               attribution, a shift or cash write, a forecast, open shifts the role may not read,
 *               unsupported) ends the run HERE, after the kill switch and the entitlement check and
 *               before the budget pre-check and the quota reservation: nothing is read or charged.
 *   execute   : the pure renderer over the evidence pack.
 *
 * ENTITLEMENT: the production plan catalogue grants no AI feature, so in production this feature
 * answers `unavailable / not_entitled` until a later, gated migration grants
 * `ai.manager_shift.ask_explain`. No migration and no catalogue grant are part of RT-1696.
 */
import { DETERMINISTIC_ROUTE_KEY, type AiDeterministicFeatureDefinition } from "../gateway/ai-feature";
import { MSH_FEATURE_ID, MSH_OUTPUT_SCHEMA_ID, MSH_PROMPT_TEMPLATE_ID, MSH_PROMPT_TEMPLATE_VERSION } from "./msh.constants";
import { matchShiftRequest } from "./msh.matcher";
import { citedRefsOf, ManagerShiftAnswerSchema, type ManagerShiftAnswer } from "./msh.output";
import { renderShiftAnswer } from "./msh.render";
import { MshRunParamsSchema } from "./msh.request";

export const managerShiftFeature: AiDeterministicFeatureDefinition = {
  tier: "deterministic_no_model",
  featureId: MSH_FEATURE_ID,
  routeKey: DETERMINISTIC_ROUTE_KEY,
  promptTemplateId: MSH_PROMPT_TEMPLATE_ID,
  promptTemplateVersion: MSH_PROMPT_TEMPLATE_VERSION,
  outputSchemaId: MSH_OUTPUT_SCHEMA_ID,
  outputSchema: ManagerShiftAnswerSchema,
  extractEvidenceRefs: (output) => citedRefsOf(output as ManagerShiftAnswer),
  execute: (pack) => renderShiftAnswer(pack),
  preflight: (input) => {
    const parsed = MshRunParamsSchema.safeParse(input);
    // The route validated the request and added the role; anything else is a programming error.
    if (!parsed.success) throw new Error("the Manager Shift request reached the gateway unvalidated");
    const outcome = matchShiftRequest(parsed.data);
    return outcome.kind === "refusal" ? { code: outcome.code } : null;
  },
};
