/** Request shapes of `support-access.openapi.yaml` (RTV-58). Anything outside them is a 400 `validation_error`. */
import { z } from "zod";

import {
  InvalidCursorError,
  KEY_INSTANT,
  decodeOpaque,
  encodeOpaque,
  namesRealInstant,
} from "../common/cursor/opaque-cursor";
import { NO_NUL_MESSAGE, codePointLength, hasNoNul, maxCodePoints, wellFormedText } from "../common/text-validation";
import { TICKET_REF_PATTERN } from "./dto";

export const SUPPORT_ACCESS_STATUSES = ["requested", "lapsed", "active", "expired", "ended"] as const;
export type SupportAccessStatus = (typeof SUPPORT_ACCESS_STATUSES)[number];

const REASON_MIN = 10;
const REASON_MAX = 500;

const RequestShape = z
  .object({
    tenant_id: z.string().uuid(),
    reason: z
      .string()
      .trim()
      .refine((value) => codePointLength(value) >= REASON_MIN, `must be at least ${REASON_MIN} characters`)
      .superRefine(maxCodePoints(REASON_MAX))
      .superRefine(wellFormedText)
      .refine(hasNoNul, NO_NUL_MESSAGE),
    ticket_ref: z.string().regex(TICKET_REF_PATTERN).optional(),
  })
  .strict();

export const RequestSupportAccessSchema = z.discriminatedUnion("kind", [
  RequestShape.extend({ kind: z.literal("view") }),
  RequestShape.extend({ kind: z.literal("repair"), repair_group: z.enum(["tills", "sync", "connection"]) }),
]);
export type RequestSupportAccessInput = z.infer<typeof RequestSupportAccessSchema>;

export const ApproveSupportAccessSchema = z
  .object({ duration_hours: z.union([z.literal(1), z.literal(4), z.literal(24)]) })
  .strict();
export type ApproveSupportAccessInput = z.infer<typeof ApproveSupportAccessSchema>;

/** Keyset position: `requested_at` (UTC, microseconds) and `id` of the last row served. */
export interface SupportAccessCursor {
  readonly at: string;
  readonly id: string;
}

const CursorPayload = z
  .object({ at: z.string().regex(KEY_INSTANT).refine(namesRealInstant), id: z.string().uuid() })
  .strict();

export function encodeSupportAccessCursor(position: SupportAccessCursor): string {
  return encodeOpaque({ at: position.at, id: position.id });
}

const ListShopSupportAccessShape = z.object({
  status: z.enum(SUPPORT_ACCESS_STATUSES).optional(),
  cursor: z
    .string()
    .min(1)
    .transform((raw, ctx): SupportAccessCursor => {
      try {
        return decodeOpaque(raw, CursorPayload, () => new InvalidCursorError());
      } catch {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "cursor is not valid" });
        return z.NEVER;
      }
    })
    .optional(),
  limit: z
    .string()
    .regex(/^[1-9]\d{0,2}$/, "limit must be an integer")
    .transform(Number)
    .pipe(z.number().int().min(1).max(100))
    .default("25"),
});

export const ListShopSupportAccessSchema = ListShopSupportAccessShape.strict();
export type ListShopSupportAccessQuery = z.infer<typeof ListShopSupportAccessSchema>;

export const ListOwnSupportAccessSchema = ListShopSupportAccessShape.extend({
  tenant_id: z.string().uuid().optional(),
}).strict();
export type ListOwnSupportAccessQuery = z.infer<typeof ListOwnSupportAccessSchema>;
