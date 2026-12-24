/**
 * RTV-64 data layer: one typed wrapper over the generated `apiClient` for the single operation of
 * the Manager Stock Ask/Explain contract (`ai-manager-stock-explain.openapi.yaml` 1.0.0-draft):
 *
 *   - `consoleExplainStock`: POST /api/v1/ai/manager-stock/explain
 *
 * Read-only and deterministic (tier 0, no model). The store and the product come from the page and
 * the scope header only, never from the question text. `Idempotency-Key` is required on every call:
 * the caller passes a fresh one per submit. The body is never logged here. Types come from this
 * source's own namespace (see `openapi-ts.config.ts`).
 */
import { apiClient } from "@/generated/client";
import type { AiManagerStockExplainSchema } from "@/generated/schema";

type Schemas = AiManagerStockExplainSchema.components["schemas"];

/**
 * The request body. openapi-typescript collapses the schema's `anyOf` (one of `templateId` /
 * `question`) to `unknown`, so the object part is spelled out from the generated property types.
 */
export type ManagerStockExplainRequest = {
  templateId?: Schemas["TemplateId"];
  question?: string;
  /** One store, or none for every store of a tenant-wide caller. */
  storeIds: string[];
  productId?: string;
  locale: "ar" | "en";
};
export type ManagerStockAnswer = Schemas["ManagerStockAnswer"];
export type StockTableCell = Schemas["TableCell"];
export type StockAnswerNotice = Schemas["AnswerNotice"];
export type StockAnswerDecline = Schemas["AnswerDecline"];
export type StockSourceGap = Schemas["SourceGap"];
export type StockRefusalCode = Schemas["AnswerRefusalCode"];
export type StockOperationId = Schemas["OperationId"];
export type StockTemplateId = Schemas["TemplateId"];

/** POST /api/v1/ai/manager-stock/explain. A refusal or an unavailable outcome is a 200 body. */
export async function consoleExplainStock(
  body: ManagerStockExplainRequest,
  idempotencyKey: string,
) {
  const { data, error, response } = await apiClient.POST("/api/v1/ai/manager-stock/explain", {
    params: { header: { "Idempotency-Key": idempotencyKey } },
    body,
  });
  return { status: response.status, data, error };
}
