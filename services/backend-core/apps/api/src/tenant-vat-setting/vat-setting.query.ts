/**
 * Zod schemas for `tenant-vat-setting.openapi.yaml` 1.0.0-draft (RT-1694). Strict: the tenant comes from the path and
 * the session, never the body or query (§XII), so an unknown key is a 400 `validation_error` before any read.
 */
import { z } from "zod";

import { codePointLength, hasNoNul, maxCodePoints, NO_NUL_MESSAGE, wellFormedText } from "../common/text-validation";

export const PathIdSchema = z
  .string()
  .uuid()
  .transform((id) => id.toLowerCase());

/** `Reason`: 1 to 200 characters (code points, as the database counts), no NUL, well-formed (the shared RT-611 rules). */
const ReasonSchema = z
  .string()
  .refine((text) => codePointLength(text) >= 1, "must not be empty")
  .superRefine(maxCodePoints(200))
  .refine(hasNoNul, NO_NUL_MESSAGE)
  .superRefine(wellFormedText);

export const PublishVatSettingSchema = z
  .object({
    expectedRevisionId: PathIdSchema.nullable(),
    vatRegistered: z.boolean(),
    reason: ReasonSchema,
    // The owner confirms the tenant's accountant reviewed the change; anything but `true` is a 400.
    accountantConfirmed: z.literal(true),
  })
  .strict();

export const PAGE_SIZE_DEFAULT = 50;

/** `Cursor` (opaque, base64url, at most 512) and `PageSize` (1 to 100). */
export const RevisionListQuerySchema = z
  .object({
    cursor: z.optional(z.string().regex(/^[A-Za-z0-9_-]{1,512}$/, "cursor must be an opaque continuation token")),
    page_size: z.optional(z.coerce.number().int().gte(1).lte(100)),
  })
  .strict();

export type PublishVatSettingBody = z.infer<typeof PublishVatSettingSchema>;
export type RevisionListQuery = z.infer<typeof RevisionListQuerySchema>;
