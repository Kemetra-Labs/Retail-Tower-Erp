/**
 * RT-1696 — the strict request of `POST /api/v1/ai/manager-shift/explain` (contract
 * `ManagerShiftExplainRequest`, amendment §4 and §8). Unknown keys (a smuggled `tenant_id`
 * included) are a 400: the tenant comes only from the session. Every parameter comes from the
 * panel's controls and the page route; the question text only selects a template (`msh-match/2`).
 *
 * The run params the route hands the Gateway are this request plus two facts the route resolved
 * from the session: the caller's role and whether its membership may read open shifts (owner or
 * tenant_admin with all-store access, the open-shift reads' own gate). Neither is a request field.
 */
import { z } from "zod";

import { requireTemplateOrQuestion } from "../tier0/answer";
import { MSH_ROLES, MSH_STORES_MAX, MSH_TEMPLATE_IDS } from "./msh.constants";
import { boundedArray } from "../../common/bounded-array";

const QUESTION_MAX = 500;
const Uuid = z.string().uuid().transform((id) => id.toLowerCase());
const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((d) => {
    const ms = Date.parse(`${d}T00:00:00Z`);
    return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === d;
  }, "invalid date");

/** A store-local day: today, yesterday, or a calendar date. */
const DateRefSchema = z.union([z.literal("today"), z.literal("yesterday"), z.object({ date: IsoDate }).strict()]);
export type DateRef = z.infer<typeof DateRefSchema>;

const fields = {
  templateId: z.enum(MSH_TEMPLATE_IDS).optional(),
  question: z.string().min(1).max(QUESTION_MAX).optional(),
  storeIds: boundedArray(MSH_STORES_MAX, z
    .array(Uuid)
    .max(MSH_STORES_MAX))
    .refine((ids) => new Set(ids).size === ids.length, "storeIds must be unique"),
  dateRef: DateRefSchema.optional(),
  shiftId: Uuid.optional(),
  locale: z.enum(["ar", "en"]),
};

export const ManagerShiftExplainRequestSchema = z.object(fields).strict().superRefine(requireTemplateOrQuestion);

export type ManagerShiftExplainRequest = z.infer<typeof ManagerShiftExplainRequestSchema>;

/** What the route hands the Gateway: the validated request, the caller's role and its open-shift authority. */
export const MshRunParamsSchema = z
  .object({ ...fields, callerRole: z.enum(MSH_ROLES), openShiftsAllowed: z.boolean() })
  .strict()
  .superRefine(requireTemplateOrQuestion);

export type MshRunParams = z.infer<typeof MshRunParamsSchema>;
