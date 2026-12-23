/**
 * RTV-56 data layer: one typed wrapper over the generated `apiClient` for the single operation of
 * the Manager Catalog Quality Ask/Explain contract (`ai-manager-catalog-explain.openapi.yaml`
 * 1.0.0-draft; runtime RT-1689):
 *
 *   - `consoleExplainCatalogQuality`: POST /api/v1/ai/manager-catalog/explain
 *
 * Read-only and deterministic (tier 0, no model). The request carries its scope from the panel's
 * controls and the page route only, never from the question text. `Idempotency-Key` is required on
 * every call: the caller passes a fresh one per submit. The body is never logged here. Types come
 * from this source's own namespace (see `openapi-ts.config.ts`).
 */
import { apiClient } from "@/generated/client";
import type { AiManagerCatalogExplainSchema } from "@/generated/schema";

type Schemas = AiManagerCatalogExplainSchema.components["schemas"];

/**
 * The request body. openapi-typescript collapses the schema's `anyOf` (one of `templateId` /
 * `question`) to `unknown`, so the object part is spelled out from the generated property types.
 */
export type ManagerCatalogExplainRequest = {
  templateId?: Schemas["TemplateId"];
  question?: string;
  storeIds: string[];
  batchId?: string;
  from?: string;
  to?: string;
  locale: "ar" | "en";
};
export type ManagerCatalogAnswer = Schemas["ManagerCatalogAnswer"];
export type CatalogTableCell = Schemas["TableCell"];
export type CatalogAnswerNotice = Schemas["AnswerNotice"];
export type CatalogAnswerDecline = Schemas["AnswerDecline"];
export type CatalogSourceGap = Schemas["SourceGap"];
export type CatalogRefusalCode = Schemas["AnswerRefusalCode"];
export type CatalogOperationId = Schemas["OperationId"];
export type CatalogTemplateId = Schemas["TemplateId"];

/** POST /api/v1/ai/manager-catalog/explain. A refusal or an unavailable outcome is a 200 body. */
export async function consoleExplainCatalogQuality(
  body: ManagerCatalogExplainRequest,
  idempotencyKey: string,
) {
  const { data, error, response } = await apiClient.POST("/api/v1/ai/manager-catalog/explain", {
    params: { header: { "Idempotency-Key": idempotencyKey } },
    body,
  });
  return { status: response.status, data, error };
}
