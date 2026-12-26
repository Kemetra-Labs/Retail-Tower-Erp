/**
 * RTV-64 — the strict request of `POST /api/v1/ai/manager-stock/explain` (contract
 * `ManagerStockExplainRequest`). Unknown keys (a smuggled `tenant_id` included) are a 400: the tenant comes
 * only from the session. Every parameter comes from the panel's controls and the page route; the question
 * text only selects a template (`mst-match/1`).
 *
 * `storeIds` holds at most one store: the stock reads answer for one store or for the caller's whole scope,
 * and an answer never merges two reads.
 */
import { z } from "zod";

import { requireTemplateOrQuestion } from "../tier0/answer";
import { MST_TEMPLATE_IDS } from "./mst.constants";
import { boundedArray } from "../../common/bounded-array";

const QUESTION_MAX = 500;
const Uuid = z.string().uuid().transform((id) => id.toLowerCase());

const fields = {
  templateId: z.enum(MST_TEMPLATE_IDS).optional(),
  question: z.string().min(1).max(QUESTION_MAX).optional(),
  storeIds: boundedArray(1, z.array(Uuid).max(1)),
  productId: Uuid.optional(),
  locale: z.enum(["ar", "en"]),
};

/** The run params the route hands the Gateway are this request: the match needs nothing from the session. */
export const ManagerStockExplainRequestSchema = z.object(fields).strict().superRefine(requireTemplateOrQuestion);

export type ManagerStockExplainRequest = z.infer<typeof ManagerStockExplainRequestSchema>;
