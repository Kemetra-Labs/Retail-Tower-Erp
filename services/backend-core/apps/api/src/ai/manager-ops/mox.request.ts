/**
 * RT-1667 — the strict request of `POST /api/v1/ai/manager-ops/explain` (contract
 * `ManagerOpsExplainRequest`). Unknown keys (a smuggled `tenant_id` included) are a 400: the tenant
 * comes only from the session. Every parameter comes from the panel's controls; the question text
 * only selects a template (`mox-match/1`).
 */
import { z } from "zod";

import { MOX_TEMPLATE_IDS } from "./mox.constants";

const QUESTION_MAX = 500;
const Uuid = z.string().uuid().transform((id) => id.toLowerCase());

/** The intent of the answer the caller is asking about (OPS-06 explains its completeness; nothing is read). */
const PreviousIntentSchema = z
  .object({
    templateId: z.enum(MOX_TEMPLATE_IDS),
    saleRef: Uuid.optional(),
    storeId: Uuid.nullable(),
  })
  .strict();

export const ManagerOpsExplainRequestSchema = z
  .object({
    templateId: z.enum(MOX_TEMPLATE_IDS).optional(),
    question: z.string().min(1).max(QUESTION_MAX).optional(),
    saleRef: Uuid.optional(),
    storeId: Uuid.nullable(),
    period: z.literal("current"),
    locale: z.enum(["ar", "en"]),
    previousIntent: PreviousIntentSchema.optional(),
  })
  .strict()
  .superRefine((request, ctx) => {
    if (request.templateId === undefined && request.question === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["templateId"], message: "templateId or question is required" });
    }
  });

export type ManagerOpsExplainRequest = z.infer<typeof ManagerOpsExplainRequestSchema>;
