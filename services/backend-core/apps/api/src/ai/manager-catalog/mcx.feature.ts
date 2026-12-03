/**
 * RT-1689 — the Manager Catalog Quality Ask/Explain feature definition
 * (`AiDeterministicFeatureDefinition`, Tier 0 `deterministic_no_model`), registered exactly as
 * Manager Sales and Manager Ops.
 *
 *   preflight : the deterministic intent match over the run params (the request and the caller's role,
 *               from the session). A product refusal (medication equivalence, a catalog write, a match
 *               suggestion, finance, forecast, a source the role may not read, no batch, unsupported)
 *               ends the run HERE, after the kill switch and the entitlement check and before the
 *               budget pre-check and the quota reservation: nothing is read or charged.
 *   execute   : the pure renderer over the evidence pack.
 *
 * ENTITLEMENT: the production plan catalogue grants no AI feature, so in production this feature
 * answers `unavailable / not_entitled` until a later, gated migration grants
 * `ai.manager_catalog.ask_explain`. No migration and no catalogue grant are part of RT-1689.
 */
import { DETERMINISTIC_ROUTE_KEY, type AiDeterministicFeatureDefinition } from "../gateway/ai-feature";
import { MCX_FEATURE_ID, MCX_OUTPUT_SCHEMA_ID, MCX_PROMPT_TEMPLATE_ID, MCX_PROMPT_TEMPLATE_VERSION } from "./mcx.constants";
import { matchCatalogRequest } from "./mcx.matcher";
import { citedRefsOf, ManagerCatalogAnswerSchema, type ManagerCatalogAnswer } from "./mcx.output";
import { renderCatalogAnswer } from "./mcx.render";
import { McxRunParamsSchema } from "./mcx.request";

export const managerCatalogFeature: AiDeterministicFeatureDefinition = {
  tier: "deterministic_no_model",
  featureId: MCX_FEATURE_ID,
  routeKey: DETERMINISTIC_ROUTE_KEY,
  promptTemplateId: MCX_PROMPT_TEMPLATE_ID,
  promptTemplateVersion: MCX_PROMPT_TEMPLATE_VERSION,
  outputSchemaId: MCX_OUTPUT_SCHEMA_ID,
  outputSchema: ManagerCatalogAnswerSchema,
  extractEvidenceRefs: (output) => citedRefsOf(output as ManagerCatalogAnswer),
  execute: (pack) => renderCatalogAnswer(pack),
  preflight: (input) => {
    const parsed = McxRunParamsSchema.safeParse(input);
    // The route validated the request and added the role; anything else is a programming error.
    if (!parsed.success) throw new Error("the Manager Catalog request reached the gateway unvalidated");
    const outcome = matchCatalogRequest(parsed.data);
    return outcome.kind === "refusal" ? { code: outcome.code } : null;
  },
};
