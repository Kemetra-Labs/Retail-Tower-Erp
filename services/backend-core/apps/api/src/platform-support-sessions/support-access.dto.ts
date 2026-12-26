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
import { boundedArray } from "../common/bounded-array";

export const SUPPORT_ACCESS_STATUSES = ["requested", "lapsed", "active", "expired", "ended"] as const;
export type SupportAccessStatus = (typeof SUPPORT_ACCESS_STATUSES)[number];

/** Trimmed text of `min` to `max` characters that Postgres can store. */
export const boundedText = (min: number, max: number) =>
  z
    .string()
    .trim()
    .refine((value) => codePointLength(value) >= min, `must be at least ${min} characters`)
    .superRefine(maxCodePoints(max))
    .superRefine(wellFormedText)
    .refine(hasNoNul, NO_NUL_MESSAGE);

const RequestShape = z
  .object({
    tenant_id: z.string().uuid(),
    reason: boundedText(10, 500),
    ticket_ref: z.string().regex(TICKET_REF_PATTERN).optional(),
  })
  .strict();

export const RequestSupportAccessSchema = z.discriminatedUnion("kind", [
  RequestShape.extend({ kind: z.literal("view") }),
  RequestShape.extend({ kind: z.literal("repair"), repair_group: z.enum(["tills", "sync", "connection"]) }),
]);
export type RequestSupportAccessInput = z.infer<typeof RequestSupportAccessSchema>;

const CONTACT_ATTEMPT_MAX_AGE_MS = 7 * 24 * 3_600_000;
const ContactAttemptShape = z
  .object({
    at: z
      .string()
      .datetime({ offset: true })
      .refine((value) => {
        const age = Date.now() - Date.parse(value);
        return age >= 0 && age <= CONTACT_ATTEMPT_MAX_AGE_MS;
      }, "must be in the last 7 days")
      .transform((value) => new Date(value).toISOString()),
    note: boundedText(5, 200),
  })
  .strict();

export const StartEmergencySchema = RequestShape.extend({ contact_attempts: boundedArray(10, z.array(ContactAttemptShape).min(2).max(10)) });
export type StartEmergencyInput = z.infer<typeof StartEmergencySchema>;

export const ReportEmergencySchema = z.object({ report: boundedText(10, 2000) }).strict();
export type ReportEmergencyInput = z.infer<typeof ReportEmergencySchema>;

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
