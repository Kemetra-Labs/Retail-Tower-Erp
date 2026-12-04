/**
 * Zod schemas for `tenant-vat-setting.openapi.yaml` 1.0.0-draft (RT-1694). Strict: the tenant comes from the path and
 * the session, never the body or query (§XII), so an unknown key is a 400 `validation_error` before any read.
 */
import { z } from "zod";

const UuidSchema = z
  .string()
  .uuid()
  .transform((id) => id.toLowerCase());

export const PathIdSchema = UuidSchema;

/** A UTF-16 surrogate without its pair: not Unicode text (jsonb refuses it in the audit row). */
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** `Reason`: 1 to 200 characters (code points, as the database counts), no NUL, well-formed. */
const ReasonSchema = z
  .string()
  .refine((text) => [...text].length >= 1 && [...text].length <= 200, "must be 1 to 200 characters")
  .refine((text) => !text.includes("\u0000"), "must not contain NUL")
  .refine((text) => !LONE_SURROGATE_RE.test(text), "must be well-formed Unicode text");

export const PublishVatSettingSchema = z
  .object({
    expectedRevisionId: UuidSchema.nullable(),
    vatRegistered: z.boolean(),
    reason: ReasonSchema,
    // The owner confirms the tenant's accountant reviewed the change; anything but `true` is a 400.
    accountantConfirmed: z.literal(true),
  })
  .strict();

export const PAGE_SIZE_DEFAULT = 50;
export const PAGE_SIZE_MAX = 100;

export const RevisionListQuerySchema = z
  .object({
    cursor: z
      .string()
      .min(1)
      .max(512)
      .regex(/^[A-Za-z0-9_-]+$/, "cursor must be an opaque continuation token")
      .optional(),
    page_size: z.coerce.number().int().min(1).max(PAGE_SIZE_MAX).optional(),
  })
  .strict();

export type PublishVatSettingBody = z.infer<typeof PublishVatSettingSchema>;
export type RevisionListQuery = z.infer<typeof RevisionListQuerySchema>;
