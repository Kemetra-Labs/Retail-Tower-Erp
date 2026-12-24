/**
 * RTV-64 — the Manager Stock Ask/Explain feature definition (`AiDeterministicFeatureDefinition`, Tier 0
 * `deterministic_no_model`), registered exactly as Manager Sales, Ops, Catalog and Shift.
 *
 *   preflight : the deterministic intent match. A product refusal ends the run HERE, after the kill switch
 *               and the entitlement check and before the budget pre-check and the quota reservation: nothing
 *               is read or charged.
 *   execute   : the pure renderer over the evidence pack.
 *
 * ENTITLEMENT: no plan version grants this feature and RTV-64 adds no migration, so in production it answers
 * `unavailable / not_entitled` until a later, gated migration publishes a plan with
 * `ai.manager_stock.ask_explain` and a shop is granted it.
 */
import { DETERMINISTIC_ROUTE_KEY, type AiDeterministicFeatureDefinition } from "../gateway/ai-feature";
import { MST_FEATURE_ID, MST_OUTPUT_SCHEMA_ID, MST_PROMPT_TEMPLATE_ID, MST_PROMPT_TEMPLATE_VERSION } from "./mst.constants";
import { matchStockRequest } from "./mst.matcher";
import { citedRefsOf, ManagerStockAnswerSchema, type ManagerStockAnswer } from "./mst.output";
import { renderStockAnswer } from "./mst.render";
import { ManagerStockExplainRequestSchema } from "./mst.request";

export const managerStockFeature: AiDeterministicFeatureDefinition = {
  tier: "deterministic_no_model",
  featureId: MST_FEATURE_ID,
  routeKey: DETERMINISTIC_ROUTE_KEY,
  promptTemplateId: MST_PROMPT_TEMPLATE_ID,
  promptTemplateVersion: MST_PROMPT_TEMPLATE_VERSION,
  outputSchemaId: MST_OUTPUT_SCHEMA_ID,
  outputSchema: ManagerStockAnswerSchema,
  extractEvidenceRefs: (output) => citedRefsOf(output as ManagerStockAnswer),
  execute: (pack) => renderStockAnswer(pack),
  preflight: (input) => {
    const parsed = ManagerStockExplainRequestSchema.safeParse(input);
    // The route validated the request; anything else is a programming error.
    if (!parsed.success) throw new Error("the Manager Stock request reached the gateway unvalidated");
    const outcome = matchStockRequest(parsed.data);
    return outcome.kind === "refusal" ? { code: outcome.code } : null;
  },
};
