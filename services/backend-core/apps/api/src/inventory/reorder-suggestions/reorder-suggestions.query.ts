/**
 * RT-1840 — request schemas of `inventory/reorder-suggestions.yaml`: `consoleListReorderSuggestions`, and RTV-54's
 * `consoleGetReorderExplanation` (a required `store_id` and nothing else, plus the `productId` of the path).
 *
 * The list's optional keys: `store_id` (a UUID), `target_cover_days` (an integer 1..90, default 14), `lead_time_days` (RTV-86,
 * 0..60, default 0), `demand_change_percent` (RTV-86, -50..200, default 0), `limit` (an integer
 * 1..100, default 50) and `cursor` (an opaque continuation token). `.strict()` makes any other key a 400; a repeated key
 * arrives as an array and is a 400. Every refusal here is a 400 `validation_error`, raised by the pipe after the guards
 * and before any read. Whether a well-formed `cursor` was issued for this query is the service's check (also a 400).
 */
import { z } from "zod";

export const REORDER_TARGET_DEFAULT = 14;
export const REORDER_TARGET_MAX = 90;
const REORDER_LEAD_TIME_MAX = 60;
const REORDER_DEMAND_CHANGE_MIN = -50;
const REORDER_DEMAND_CHANGE_MAX = 200;
export const REORDER_LIMIT_DEFAULT = 50;
export const REORDER_LIMIT_MAX = 100;
export const REORDER_CURSOR_MAX_LENGTH = 1024;

/** A digit string as a bounded integer, never `z.coerce`: an array (`limit[]=5`) must not coerce. */
export const boundedInteger = (name: string, max: number) =>
  z
    .string()
    .regex(/^\d{1,3}$/, `${name} must be an integer`)
    .transform(Number)
    .pipe(z.number().int().min(1).max(max));

/** RTV-86: an optional sign and up to three digits, within the two bounds. */
const signedPercent = z
  .string()
  .regex(/^-?\d{1,3}$/, "demand_change_percent must be an integer")
  .transform(Number)
  .pipe(z.number().int().min(REORDER_DEMAND_CHANGE_MIN).max(REORDER_DEMAND_CHANGE_MAX));

export const uuidParameter = (name: string) =>
  z
    .string()
    .uuid(`${name} must be a valid UUID`)
    .transform((id) => id.toLowerCase());

export const ConsoleReorderSuggestionsQuerySchema = z
  .object({
    store_id: uuidParameter("store_id").optional(),
    target_cover_days: boundedInteger("target_cover_days", REORDER_TARGET_MAX).optional(),
    lead_time_days: z
      .string()
      .regex(/^\d{1,2}$/, "lead_time_days must be an integer")
      .transform(Number)
      .pipe(z.number().int().min(0).max(REORDER_LEAD_TIME_MAX))
      .optional(),
    demand_change_percent: signedPercent.optional(),
    limit: boundedInteger("limit", REORDER_LIMIT_MAX).optional(),
    cursor: z
      .string()
      .min(1)
      .max(REORDER_CURSOR_MAX_LENGTH)
      .regex(/^[A-Za-z0-9_-]+$/, "cursor must be an opaque continuation token")
      .optional(),
  })
  .strict();

export type ConsoleReorderSuggestionsQuery = z.infer<typeof ConsoleReorderSuggestionsQuerySchema>;

export const ExplainedProductIdSchema = uuidParameter("productId");

export const ConsoleReorderExplanationQuerySchema = z.object({ store_id: uuidParameter("store_id") }).strict();

export type ConsoleReorderExplanationQuery = z.infer<typeof ConsoleReorderExplanationQuerySchema>;
