/**
 * RTV-143 — request schema of `inventory/not-selling.yaml` (`consoleListNotSellingStock`): `store_id` (a UUID), `limit`
 * (an integer 1..100, default 50) and `cursor` (an opaque continuation token), all optional. `.strict()` makes any other
 * key a 400; a repeated key arrives as an array and is a 400. Every refusal here is a 400 `validation_error`, raised by
 * the pipe after the guards and before any read. Whether a well-formed `cursor` was issued for this query is the
 * service's check (also a 400).
 */
import { z } from "zod";

import { boundedInteger, uuidParameter } from "../reorder-suggestions/reorder-suggestions.query";

export const NOT_SELLING_LIMIT_DEFAULT = 50;
export const NOT_SELLING_LIMIT_MAX = 100;
export const NOT_SELLING_CURSOR_MAX_LENGTH = 1024;

export const ConsoleNotSellingQuerySchema = z
  .object({
    store_id: uuidParameter("store_id").optional(),
    limit: boundedInteger("limit", NOT_SELLING_LIMIT_MAX).optional(),
    cursor: z
      .string()
      .min(1)
      .max(NOT_SELLING_CURSOR_MAX_LENGTH)
      .regex(/^[A-Za-z0-9_-]+$/, "cursor must be an opaque continuation token")
      .optional(),
  })
  .strict();

export type ConsoleNotSellingQuery = z.infer<typeof ConsoleNotSellingQuerySchema>;
