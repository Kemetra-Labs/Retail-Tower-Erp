/**
 * RT-1840 — request schemas of `inventory/reorder-suggestions.yaml`: `consoleListReorderSuggestions`, and RTV-54's
 * `consoleGetReorderExplanation` (a required `store_id` and nothing else, plus the `productId` of the path).
 *
 * The list has four optional keys: `store_id` (a UUID), `target_cover_days` (an integer 1..90, default 14), `limit` (an integer
 * 1..100, default 50) and `cursor` (an opaque continuation token). `.strict()` makes any other key a 400; a repeated key
 * arrives as an array and is a 400. Every refusal here is a 400 `validation_error`, raised by the pipe after the guards
 * and before any read. Whether a well-formed `cursor` was issued for this query is the service's check (also a 400).
 */
import { z } from "zod";

export const REORDER_TARGET_DEFAULT = 14;
export const REORDER_TARGET_MAX = 90;
export const REORDER_LIMIT_DEFAULT = 50;
export const REORDER_LIMIT_MAX = 100;
export const REORDER_CURSOR_MAX_LENGTH = 1024;

/** A digit string as a bounded integer, never `z.coerce`: an array (`limit[]=5`) must not coerce. */
const boundedInteger = (name: string, max: number) =>
  z
    .string()
    .regex(/^\d{1,3}$/, `${name} must be an integer`)
    .transform(Number)
    .pipe(z.number().int().min(1).max(max));

const uuidParameter = (name: string) =>
  z
    .string()
    .uuid(`${name} must be a valid UUID`)
    .transform((id) => id.toLowerCase());

export const ConsoleReorderSuggestionsQuerySchema = z
  .object({
    store_id: uuidParameter("store_id").optional(),
    target_cover_days: boundedInteger("target_cover_days", REORDER_TARGET_MAX).optional(),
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
