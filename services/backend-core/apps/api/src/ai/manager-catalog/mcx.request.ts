/**
 * RT-1689 — the strict request of `POST /api/v1/ai/manager-catalog/explain` (contract
 * `ManagerCatalogExplainRequest`, amendment §7). Unknown keys (a smuggled `tenant_id` included) are
 * a 400: the tenant comes only from the session. Every parameter comes from the panel's controls and
 * the page route; the question text only selects a template (`mcx-match/1`).
 *
 * The run params the route hands the Gateway are this request plus the caller's role, which the
 * route resolved from the session (`McxRunParamsSchema`); the role is never a request field.
 */
import { z } from "zod";

import { requireTemplateOrQuestion } from "../tier0/answer";
import { MCX_PERIOD_MAX_DAYS, MCX_ROLES, MCX_TEMPLATE_IDS } from "./mcx.constants";
import { boundedArray } from "../../common/bounded-array";

const QUESTION_MAX = 500;
const STORES_MAX = 500;
const DAY_MS = 86_400_000;
const Uuid = z.string().uuid().transform((id) => id.toLowerCase());
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), "invalid date");

const fields = {
  templateId: z.enum(MCX_TEMPLATE_IDS).optional(),
  question: z.string().min(1).max(QUESTION_MAX).optional(),
  storeIds: boundedArray(STORES_MAX, z.array(Uuid).max(STORES_MAX)),
  batchId: Uuid.optional(),
  runId: z.union([Uuid, z.literal("latest")]).optional(),
  from: IsoDate.optional(),
  to: IsoDate.optional(),
  locale: z.enum(["ar", "en"]),
};

type PeriodFields = { readonly from?: string | undefined; readonly to?: string | undefined };

/** `from` and `to` come together, `from <= to`, at most 31 days. */
function checkPeriod(request: PeriodFields, ctx: z.RefinementCtx): void {
  if ((request.from === undefined) !== (request.to === undefined)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["to"], message: "from and to come together" });
    return;
  }
  if (request.from === undefined || request.to === undefined) return;
  const days = (Date.parse(`${request.to}T00:00:00Z`) - Date.parse(`${request.from}T00:00:00Z`)) / DAY_MS + 1;
  if (days < 1 || days > MCX_PERIOD_MAX_DAYS) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["to"], message: `the period is 1 to ${MCX_PERIOD_MAX_DAYS} days` });
}

/** The cross-field rules of the request and of the run params: a chip or a question, and the period. */
function refineRequest(request: PeriodFields & { readonly templateId?: string | undefined; readonly question?: string | undefined }, ctx: z.RefinementCtx): void {
  requireTemplateOrQuestion(request, ctx);
  checkPeriod(request, ctx);
}

export const ManagerCatalogExplainRequestSchema = z.object(fields).strict().superRefine(refineRequest);

export type ManagerCatalogExplainRequest = z.infer<typeof ManagerCatalogExplainRequestSchema>;

/** What the route hands the Gateway: the validated request and the caller's role (from the session). */
export const McxRunParamsSchema = z
  .object({ ...fields, callerRole: z.enum(MCX_ROLES) })
  .strict()
  .superRefine(refineRequest);

export type McxRunParams = z.infer<typeof McxRunParamsSchema>;
