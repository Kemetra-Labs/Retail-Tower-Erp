/**
 * RT-1849 (RT-1831 A5a) data layer: one typed wrapper over the generated `apiClient` for the single
 * operation of the Manager Shift & Cash Ask/Explain contract (`ai-manager-shift-explain.openapi.yaml`
 * 1.0.0-draft; runtime RT-1696):
 *
 *   - `consoleExplainShift`: POST /api/v1/ai/manager-shift/explain
 *
 * Read-only and deterministic (tier 0, no model). The request carries its scope from the panel's
 * controls and the page route only, never from the question text. `Idempotency-Key` is required on
 * every call: the caller passes a fresh one per submit. The cookie transport is on the generated
 * client. The body is never logged here. Types come from this source's own namespace: its
 * components are not in the composed `components` type (see `openapi-ts.config.ts`).
 */
import { apiClient } from "@/generated/client";
import type { AiManagerShiftExplainSchema } from "@/generated/schema";

type Schemas = AiManagerShiftExplainSchema.components["schemas"];

/**
 * The request body. openapi-typescript collapses the schema's `anyOf` (one of `templateId` /
 * `question`) to `unknown`, so the object part is spelled out from the generated property types.
 */
export type ManagerShiftExplainRequest = {
  templateId?: Schemas["TemplateId"];
  question?: string;
  storeIds: string[];
  dateRef?: Schemas["DateRef"];
  shiftId?: string;
  locale: "ar" | "en";
};
export type ManagerShiftAnswer = Schemas["ManagerShiftAnswer"];
export type ShiftTableCell = Schemas["TableCell"];
export type ShiftAnswerNotice = Schemas["AnswerNotice"];
export type ShiftAnswerDecline = Schemas["AnswerDecline"];
export type ShiftSourceGap = Schemas["SourceGap"];
export type ShiftRefusalCode = Schemas["AnswerRefusalCode"];
export type ShiftOperationId = Schemas["OperationId"];
export type ShiftTemplateId = Schemas["TemplateId"];
export type ShiftDateRef = Schemas["DateRef"];

/** POST /api/v1/ai/manager-shift/explain. A refusal or an unavailable outcome is a 200 body. */
export async function consoleExplainShift(
  body: ManagerShiftExplainRequest,
  idempotencyKey: string,
) {
  const { data, error, response } = await apiClient.POST("/api/v1/ai/manager-shift/explain", {
    params: { header: { "Idempotency-Key": idempotencyKey } },
    body,
  });
  return { status: response.status, data, error };
}
