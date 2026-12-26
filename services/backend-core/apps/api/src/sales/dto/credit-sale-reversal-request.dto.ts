/**
 * CreditSaleReversalRequest — Zod mirror of `pos-sales/sales.yaml`
 * `CreditSaleReversalRequest` (Jira RT-577; owner rulings D6 / D8). Strict:
 * tenant / store / actor / role / timestamps / every amount except the refund
 * tenders are server-owned and rejected (FR-061).
 *
 * The cross-field rules the contract states with if/then/else, each a 400:
 *   - `kind: return` requires `lines`, forbids `businessDate`, and its refund
 *     tenders are cash only (`RefundTender`);
 *   - `kind: void` forbids `lines`; its refund tenders may mirror a card tender
 *     (`CreditReversalRefundTender`, D8) or, RT-1343 item 2, a voucher tender;
 *   - a `cash` or `voucher` tender carries no `reference`.
 * `approval` (RT-530 shape) and a void's `businessDate` stay OPTIONAL in shape:
 * a missing one is the service's contract refusal, not a 400.
 */
import { z } from "zod";

import { boundedArray } from "../../common/bounded-array";
import { MAX_REFUND_TENDERS, MAX_RETURN_LINES, ReturnLineRequestSchema } from "./record-return-request.dto";
import { VoidApprovalSchema } from "./record-void-request.dto";
import { UUID_RE_I } from "../../common/ids";

const AMOUNT_RE = /^\d{1,15}(\.\d{1,4})?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/**
 * At least one non-whitespace character and no NUL anywhere (the contract
 * `reason` pattern), checked as two linear tests rather than one backtracking
 * regular expression.
 */
const isReason = (v: string): boolean => !v.includes("\u0000") && /\S/u.test(v);

/** No NUL in a stored text column (Postgres refuses it: 22021, never a 500). */
const hasNoNul = (v: string): boolean => !v.includes("\u0000");
const NO_NUL = "must not hold a NUL character";

/** The RT-530 approval shape, with its stored policy version NUL-free. */
const CreditReversalApprovalSchema = VoidApprovalSchema.refine((a) => hasNoNul(a.policyVersion), {
  message: NO_NUL,
  path: ["policyVersion"],
});

const isCalendarDay = (v: string): boolean => {
  const d = new Date(`${v}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

export const CreditReversalRefundTenderSchema = z
  .object({
    // RT-1343 item 2: `voucher` mirrors a voucher sale tender on a void (a return stays cash only).
    // RTV-170: a wallet or InstaPay sale tender is mirrored the same way (paid back outside the drawer).
    method: z.enum(["cash", "card_external", "voucher", "mobile_wallet", "instapay"]),
    amount: z.string().regex(AMOUNT_RE, "must be a non-negative exact-decimal string"),
    tenderRef: z.string().regex(UUID_RE_I, "must be a uuid").optional(),
    reference: z.string().regex(/^[A-Z0-9]{1,6}$/).optional(),
  })
  .strict()
  .refine(
    (t) => (t.method !== "cash" && t.method !== "voucher") || t.reference === undefined,
    "only a card, wallet or InstaPay refund carries a reference",
  );

export const CreditSaleReversalRequestSchema = z
  .object({
    sourceSystem: z.string().min(1).max(100).refine(hasNoNul, NO_NUL),
    externalId: z.string().min(1).max(200).refine(hasNoNul, NO_NUL),
    kind: z.enum(["void", "return"]),
    lines: boundedArray(
      MAX_RETURN_LINES,
      z
        .array(ReturnLineRequestSchema)
        .min(1)
        .refine(
          (lines) => new Set(lines.map((l) => l.lineRef.toLowerCase())).size === lines.length,
          "each lineRef may appear at most once",
        ),
    ).optional(),
    refundTenders: boundedArray(MAX_REFUND_TENDERS, z.array(CreditReversalRefundTenderSchema)),
    reason: z.string().min(1).max(500).refine(isReason, "must hold a non-whitespace character and no NUL"),
    businessDate: z.string().regex(DATE_RE).refine(isCalendarDay).optional(),
    approval: CreditReversalApprovalSchema.optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    if (body.kind === "return") {
      if (body.lines === undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["lines"], message: "a return names its lines" });
      if (body.businessDate !== undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["businessDate"], message: "only a void carries a businessDate" });
      }
      body.refundTenders.forEach((t, i) => {
        if (t.method !== "cash" || t.tenderRef !== undefined || t.reference !== undefined) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["refundTenders", i], message: "a return refunds in cash only" });
        }
      });
    } else if (body.lines !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["lines"], message: "a void names no lines" });
    }
  });

export type CreditSaleReversalRequestDto = z.infer<typeof CreditSaleReversalRequestSchema>;
export type CreditReversalRefundTenderDto = z.infer<typeof CreditReversalRefundTenderSchema>;
