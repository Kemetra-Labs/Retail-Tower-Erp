/**
 * RTV-85 — the strict request of `POST /api/v1/ai/answer-feedback` (contract
 * `ai-answer-feedback.openapi.yaml` 1.0.0-draft), and who may rate which Ask.
 *
 * There is no free text and no field for a store, a figure or the question: an unknown key (a smuggled
 * `tenant_id` included) is a 400, so nothing a person typed can reach the audit log.
 */
import { z } from "zod";

import { MCX_FEATURE_ID, MCX_ROLES, MCX_TEMPLATE_IDS } from "../manager-catalog/mcx.constants";
import { MOX_FEATURE_ID, MOX_TEMPLATE_IDS } from "../manager-ops/mox.constants";
import { MSX_FEATURE_ID, MSX_TEMPLATE_IDS } from "../manager-sales/msx.constants";
import { MSH_FEATURE_ID, MSH_ROLES, MSH_TEMPLATE_IDS } from "../manager-shift/msh.constants";
import { MST_FEATURE_ID, MST_ROLES, MST_TEMPLATE_IDS } from "../manager-stock/mst.constants";

export const ANSWER_RATED_AUDIT_ACTION = "ai.answer.rated";

const MANAGERS = ["owner", "tenant_admin", "store_manager"] as const;

/** Each Ask: its templates and the roles of its explain route (`ai-skill-registration.spec.ts` pins those). */
export const RATED_ASKS = {
  [MSX_FEATURE_ID]: { templateIds: MSX_TEMPLATE_IDS, roles: MANAGERS },
  [MSH_FEATURE_ID]: { templateIds: MSH_TEMPLATE_IDS, roles: MSH_ROLES },
  [MOX_FEATURE_ID]: { templateIds: MOX_TEMPLATE_IDS, roles: ["owner", "tenant_admin"] },
  [MST_FEATURE_ID]: { templateIds: MST_TEMPLATE_IDS, roles: MST_ROLES },
  [MCX_FEATURE_ID]: { templateIds: MCX_TEMPLATE_IDS, roles: MCX_ROLES },
} as const satisfies Record<string, { readonly templateIds: readonly string[]; readonly roles: readonly string[] }>;

/** `figure_wrong`: a number is wrong. `other_question`: not what was asked. `not_clear`: hard to understand. */
export const WRONG_REASONS = ["figure_wrong", "other_question", "not_clear"] as const;

export const AnswerFeedbackRequestSchema = z
  .object({
    featureId: z.enum([MSX_FEATURE_ID, MSH_FEATURE_ID, MOX_FEATURE_ID, MST_FEATURE_ID, MCX_FEATURE_ID]),
    templateId: z.string().min(1).max(16),
    verdict: z.enum(["right", "wrong"]),
    reason: z.enum(WRONG_REASONS).optional(),
  })
  .strict()
  .superRefine(({ featureId, templateId, verdict, reason }, ctx) => {
    if (!(RATED_ASKS[featureId].templateIds as readonly string[]).includes(templateId)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["templateId"], message: "templateId is not a template of this feature" });
    }
    if (verdict === "right" && reason !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["reason"], message: "reason goes with the verdict wrong" });
    }
  });

export type AnswerFeedbackRequest = z.infer<typeof AnswerFeedbackRequestSchema>;
