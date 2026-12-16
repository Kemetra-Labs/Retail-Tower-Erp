/**
 * RT-1695 — request schemas of the lost-demand record (`catalog/lost-demand.yaml` 1.0.0-draft).
 *
 * Capture body (`posCaptureLostDemand`): `.strict()`, so a smuggled tenant, store or terminal field is a 400
 * (Constitution §III); the one operator field, `operator_user_id` (RT-1844), is a claim that only the device path
 * accepts and verifies. Exactly one subject field, the one `item_kind` names (mirrors the 0151
 * `lost_demand_events_one_subject` CHECK). The description is only shape-checked here (string, at most 240 UTF-16
 * units, at least 2 characters once trimmed); the PII screen (`pii-screen.ts`) runs after, as a 422. No issue of
 * these schemas carries the submitted string (Zod's `too_small` / `too_big` / `custom` issues have no `received`).
 *
 * Summary query (`consoleGetLostDemandSummary`): `from` and `to` inclusive, `to >= from`, at most 92 days; `group_by`
 * item (default), reason, store or day; `limit` 1..100 (default 50). A repeated key arrives as an array and is a 400.
 */
import { z } from "zod";

import { isCalendarDate } from "../../common/calendar-date";
import { charCount } from "./pii-screen";

const LOST_DEMAND_REASONS = ["out_of_stock", "not_carried"] as const;
export type LostDemandReason = (typeof LOST_DEMAND_REASONS)[number];

const ITEM_KINDS = ["product", "barcode", "text"] as const;
export type LostDemandItemKind = (typeof ITEM_KINDS)[number];

const SUMMARY_GROUPS = ["item", "reason", "store", "day"] as const;
export type SummaryGroup = (typeof SUMMARY_GROUPS)[number];

/** The widest summary range: `to - from <= 91` (92 days). */
const SUMMARY_MAX_SPAN_DAYS = 91;
const SUMMARY_LIMIT_MAX = 100;
const SUMMARY_LIMIT_DEFAULT = 50;
const DAY_MS = 86_400_000;

const LowerUuid = z
  .string()
  .uuid()
  .transform((id) => id.toLowerCase());

const BusinessDate = z.string().refine(isCalendarDate, "must be a calendar date (YYYY-MM-DD)");

/** The subject field each `item_kind` requires; the other two must be absent or null. */
const SUBJECT_FIELD = { product: "product_id", barcode: "barcode", text: "description" } as const;

export const CaptureLostDemandSchema = z
  .object({
    client_event_id: LowerUuid,
    reason: z.enum(LOST_DEMAND_REASONS),
    item_kind: z.enum(ITEM_KINDS),
    product_id: LowerUuid.nullable().optional(),
    barcode: z.string().min(1).max(200).nullable().optional(),
    description: z
      .string()
      .max(240)
      .refine((s) => charCount(s.normalize("NFC").trim()) >= 2, "description must hold at least 2 characters")
      .nullable()
      .optional(),
    quantity_requested: z.number().int().min(1).max(99).default(1),
    business_day: BusinessDate,
    captured_at: z.string().datetime({ offset: true }),
    source: z.literal("cashier_manual").default("cashier_manual"),
    // RT-1844 (1.1.0-draft): the cashier claim of the device path. Its presence selects that path in
    // `LostDemandCaptureAuthGuard`; it is never trusted on its own (the attribution verifier decides).
    operator_user_id: LowerUuid.optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    for (const [kind, field] of Object.entries(SUBJECT_FIELD)) {
      const present = body[field] !== undefined && body[field] !== null;
      if (present !== (body.item_kind === kind)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message: present ? `${field} must be omitted unless item_kind is '${kind}'` : `${field} is required for item_kind '${kind}'`,
        });
      }
    }
  });

export type CaptureLostDemandBody = z.infer<typeof CaptureLostDemandSchema>;

export const LostDemandSummaryQuerySchema = z
  .object({
    from: BusinessDate,
    to: BusinessDate,
    store_id: LowerUuid.optional(),
    reason: z.enum(LOST_DEMAND_REASONS).optional(),
    group_by: z.enum(SUMMARY_GROUPS).default("item"),
    // A digit string, never `z.coerce`: an array (`limit[]=5`) must not coerce.
    limit: z
      .string()
      .regex(/^\d{1,3}$/, "limit must be an integer")
      .transform(Number)
      .pipe(z.number().int().min(1).max(SUMMARY_LIMIT_MAX))
      .default(String(SUMMARY_LIMIT_DEFAULT)),
  })
  .strict()
  .superRefine((q, ctx) => {
    const days = (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / DAY_MS;
    if (days < 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["to"], message: "to must not be before from" });
    else if (days > SUMMARY_MAX_SPAN_DAYS) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["to"], message: "the range is at most 92 days" });
    }
  });

export type LostDemandSummaryQuery = z.infer<typeof LostDemandSummaryQuerySchema>;
