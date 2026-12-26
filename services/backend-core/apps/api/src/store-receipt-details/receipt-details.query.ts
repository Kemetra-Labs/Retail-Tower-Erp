/**
 * Zod schemas of `store-receipt-details.openapi.yaml`. Strict: tenant and store come from the path, the session
 * or the device row, never the body or query (§XII). The three fields carry the pairing code's bounds, so a
 * value saved here is always one a till can print.
 */
import { z } from "zod";

const UuidSchema = z
  .string()
  .uuid()
  .transform((id) => id.toLowerCase());

export const StoreIdSchema = UuidSchema;

/** A UTF-16 surrogate without its pair: not Unicode text (jsonb refuses it in the audit row). */
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/\S/, "must not be blank")
    .refine((value) => !value.includes("\u0000"), "must not contain a NUL character")
    .refine((value) => !LONE_SURROGATE_RE.test(value), "must be well-formed Unicode");

export const SetReceiptDetailsSchema = z
  .object({
    expectedRevisionId: UuidSchema.nullable(),
    branchName: text(256),
    branchAddress: text(512),
    taxRegistrationId: text(64),
  })
  .strict();

export type SetReceiptDetailsBody = z.infer<typeof SetReceiptDetailsSchema>;

export const DeviceReadQuerySchema = z.object({}).strict();

export const IfNoneMatchSchema = z
  .string()
  .regex(/^"[0-9a-f]{64}"$/)
  .optional();
