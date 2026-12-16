/**
 * RT-1850 (RT-1831 A5b) data layer: one typed wrapper over the generated `apiClient` for the single
 * operation of the Manager Ops Ask/Explain contract, the sync doctor
 * (`ai-manager-ops-explain.openapi.yaml` 1.0.0-draft; runtime RT-1667):
 *
 *   - `consoleExplainOps`: POST /api/v1/ai/manager-ops/explain
 *
 * Read-only and deterministic (tier 0, no model); the server never calls a repair or any other
 * write for it. The request carries its scope from the page (the store filter, the sale on screen)
 * only, never from the question text. `Idempotency-Key` is required on every call: the caller
 * passes a fresh one per submit. The body is never logged here. Types come from this source's own
 * namespace: its components are not in the composed `components` type (see `openapi-ts.config.ts`).
 */
import { apiClient } from "@/generated/client";
import type { AiManagerOpsExplainSchema } from "@/generated/schema";

type Schemas = AiManagerOpsExplainSchema.components["schemas"];

/**
 * The request body. openapi-typescript collapses the schema's `anyOf` (one of `templateId` /
 * `question`) to `unknown`, so the object part is spelled out from the generated property types.
 */
export type ManagerOpsExplainRequest = {
  templateId?: Schemas["TemplateId"];
  question?: string;
  saleRef?: string;
  storeId: string | null;
  period: "current";
  locale: "ar" | "en";
  previousIntent?: Schemas["PreviousIntent"];
};
export type ManagerOpsAnswer = Schemas["ManagerOpsAnswer"];
export type OpsTableCell = Schemas["TableCell"];
export type OpsAnswerNotice = Schemas["AnswerNotice"];
export type OpsAnswerDecline = Schemas["AnswerDecline"];
export type OpsSourceGap = Schemas["SourceGap"];
export type OpsRefusalCode = Schemas["AnswerRefusalCode"];
export type OpsOperationId = Schemas["OperationId"];
export type OpsTemplateId = Schemas["TemplateId"];
export type OpsDiagnosis = Schemas["Diagnosis"];
export type OpsCompleteness = Schemas["Completeness"];

/** POST /api/v1/ai/manager-ops/explain. A refusal or an unavailable outcome is a 200 body. */
export async function consoleExplainOps(body: ManagerOpsExplainRequest, idempotencyKey: string) {
  const { data, error, response } = await apiClient.POST("/api/v1/ai/manager-ops/explain", {
    params: { header: { "Idempotency-Key": idempotencyKey } },
    body,
  });
  return { status: response.status, data, error };
}
