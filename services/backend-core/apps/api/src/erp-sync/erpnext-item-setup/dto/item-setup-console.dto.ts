/**
 * Zod schemas of `console-item-setup.openapi.yaml` 1.0.0-draft (RTV-147). Strict: the tenant comes from the path and the
 * session, never the body or query (§XII), so an unknown key is a 400 before any read.
 */
import { z } from "zod";

import { hasNoNul, NO_NUL_MESSAGE, wellFormedText } from "../../../common/text-validation";
import { DERIVED_REASONS, HELD_REASONS, type NeedsDecisionReason } from "../item-setup.rules";
import { boundedArray } from "../../../common/bounded-array";

export const PathIdSchema = z
  .string()
  .uuid()
  .transform((id) => id.toLowerCase());

/** `create` is not here: only the platform side turns creation on. */
export const SetModeSchema = z.object({ mode: z.enum(["off", "check"]) }).strict();
export const ApprovalSchema = z.object({ approved: z.boolean() }).strict();

const ProductIds = boundedArray(100, z
  .array(PathIdSchema)
  .min(1)
  .max(100))
  .refine((ids) => new Set(ids).size === ids.length, "holds a product twice");
export const AskAgainSchema = z.object({ productIds: ProductIds }).strict();
export const ChooseUnitSchema = z
  .object({
    productIds: ProductIds,
    unit: z.string().trim().min(1).max(32).refine(hasNoNul, NO_NUL_MESSAGE).superRefine(wellFormedText),
  })
  .strict();

const STATUSES = ["waiting", "ready", "suggested", "linked", "needs_decision"] as const;
export type ItemSetupStatus = (typeof STATUSES)[number];
const REASONS = [...HELD_REASONS, ...DERIVED_REASONS] as [NeedsDecisionReason, ...NeedsDecisionReason[]];

export const PAGE_SIZE_DEFAULT = 50;
export const ListQuerySchema = z
  .object({
    status: z.enum(STATUSES).optional(),
    reason: z.enum(REASONS).optional(),
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,4096}$/, "cursor must be an opaque continuation token")
      .optional(),
    page_size: z.coerce.number().int().gte(1).lte(100).optional(),
  })
  .strict()
  .refine((q) => q.reason === undefined || q.status === "needs_decision", "reason needs status=needs_decision");
export type ListQuery = z.infer<typeof ListQuerySchema>;
