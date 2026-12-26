/**
 * Zod schema of `itemSetupSubmitReport` (`erpnext-connector/item-setup-feed.yaml` 1.0.0-draft, RTV-147). `.strict()`
 * everywhere: an unknown key or a body-supplied `tenant_id` is a 400. The rules that need the pulled request (which
 * products, and what a `look` or a `create` may answer) live in the service.
 */
import { z } from "zod";

import { hasNoNul, maxCodePoints, NO_NUL_MESSAGE, wellFormedText } from "../../../common/text-validation";
import { ObservedInstant } from "../../connector-feed";
import { boundedArray } from "../../../common/bounded-array";

const text = (min: number) => z.string().min(min).superRefine(maxCodePoints(140)).refine(hasNoNul, NO_NUL_MESSAGE).superRefine(wellFormedText);
const ProductRef = z
  .string()
  .uuid()
  .transform((id) => id.toLowerCase());

const ItemFactsSchema = z
  .object({
    itemCode: text(1),
    itemName: text(0),
    stockUnit: text(1),
    disabled: z.boolean(),
    isStockItem: z.boolean(),
    isTemplate: z.boolean(),
    isFixedAsset: z.boolean(),
    hasBatchNo: z.boolean(),
    hasSerialNo: z.boolean(),
    hasExpiryDate: z.boolean(),
    itemProductRef: ProductRef.nullable(),
  })
  .strict();

const CandidateSchema = z
  .object({
    matchedBy: boundedArray(3, z
      .array(z.enum(["barcode", "sku", "name"]))
      .min(1)
      .max(3))
      .refine((v) => new Set(v).size === v.length, "holds a key twice"),
    barcodeUnit: text(1).optional(),
    item: ItemFactsSchema,
  })
  .strict();

const LineResultSchema = z.discriminatedUnion("result", [
  z.object({ productRef: ProductRef, result: z.literal("own_item"), createdNow: z.boolean(), item: ItemFactsSchema }).strict(),
  z
    .object({
      productRef: ProductRef,
      result: z.literal("candidates"),
      candidates: boundedArray(10, z.array(CandidateSchema).min(1).max(10)),
      more: z.boolean(),
    })
    .strict(),
  z
    .object({
      productRef: ProductRef,
      result: z.literal("held"),
      reason: z.enum([
        "unit_not_listed",
        "unit_ambiguous",
        "no_item_group",
        "item_group_has_tax",
        "batches_not_enabled",
        "barcode_not_accepted",
        "item_code_taken",
        "refused_by_erpnext",
      ]),
    })
    .strict(),
  z.object({ productRef: ProductRef, result: z.literal("none") }).strict(),
  z.object({ productRef: ProductRef, result: z.literal("not_reached") }).strict(),
]);

export const ItemSetupReportSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("completed"), observedAt: ObservedInstant, lines: boundedArray(100, z.array(LineResultSchema).min(1).max(100)) }).strict(),
  z.object({ outcome: z.literal("failed"), failureCode: z.enum(["not_ready", "read_failed"]), observedAt: ObservedInstant }).strict(),
]);

export type ItemFacts = z.infer<typeof ItemFactsSchema>;
export type LineResult = z.infer<typeof LineResultSchema>;
export type ItemSetupReport = z.infer<typeof ItemSetupReportSchema>;
