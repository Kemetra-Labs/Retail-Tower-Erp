/**
 * RTV-85 data layer: the rating of an Ask answer (`ai-answer-feedback.openapi.yaml` 1.0.0-draft).
 *
 *   - `consoleRateAiAnswer`: POST /api/v1/ai/answer-feedback
 *
 * The request names the Ask, the answered template and the verdict: never the question, a figure or a
 * store. `Idempotency-Key` is required on every call.
 */
import { apiClient } from "@/generated/client";
import type { AiAnswerFeedbackSchema } from "@/generated/schema";

export type AnswerFeedback =
  AiAnswerFeedbackSchema.components["schemas"]["AiAnswerFeedbackRequest"];

/** POST /api/v1/ai/answer-feedback; a 204 when the rating was accepted. */
export async function consoleRateAiAnswer(body: AnswerFeedback, idempotencyKey: string) {
  const { response } = await apiClient.POST("/api/v1/ai/answer-feedback", {
    params: { header: { "Idempotency-Key": idempotencyKey } },
    body,
  });
  return { status: response.status };
}
