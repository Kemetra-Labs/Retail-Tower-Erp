/**
 * RTV-54 pure rules of "Why is it running out?" (Stock › Reorder, opened from there and from Today).
 * No React, no fetch. The server decides whether the stock can be trusted and what may explain the
 * shortage; what lives here only finds the words and the panel's address.
 */
import type { MessageKey } from "@/i18n";
import type { ReorderExplanation } from "@/lib/reorder-suggestions-queries";

/** The product and store a panel explains. */
export interface WhyTarget {
  storeId: string;
  productId: string;
}

const PREFIX = "why";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The `?panel=` value of one product's explanation. */
export const whyPanel = (target: WhyTarget): string =>
  [PREFIX, target.storeId, target.productId].join(".");

/** The product a `?panel=` value names, or null when it is not an explanation. */
export function whyTargetOf(panel: string | null): WhyTarget | null {
  const [prefix, storeId = "", productId = "", ...rest] = (panel ?? "").split(".");
  if (prefix !== PREFIX || rest.length > 0) return null;
  return UUID.test(storeId) && UUID.test(productId) ? { storeId, productId } : null;
}

type Reason = NonNullable<ReorderExplanation["stock"]["reason"]>;
type Cause = ReorderExplanation["causes"][number];
type Kind = ReorderExplanation["movements"]["kinds"][number]["kind"];

const REASON_KEYS: Readonly<Record<Reason, MessageKey>> = {
  no_stock_record: "reorder.why.reason.noRecord",
  negative_stock: "reorder.why.reason.negative",
  cannot_be_counted_yet: "reorder.why.reason.tracked",
  never_counted: "reorder.why.reason.neverCounted",
  refused_sale_waiting: "reorder.why.reason.refusedSale",
  refused_sale_written_off: "reorder.why.reason.writtenOffSale",
  moved_while_counting: "reorder.why.reason.movedWhileCounting",
  counted_with_stock_not_for_sale: "reorder.why.reason.countedWithHeld",
  sales_not_lowering_stock: "reorder.why.reason.salesOff",
  sold_before_sales_lowered_stock: "reorder.why.reason.soldBefore",
  recorded_after_the_count: "reorder.why.reason.recordedLate",
  erpnext_change_not_imported: "reorder.why.reason.erpnextNotImported",
  sales_missing_from_stock: "reorder.why.reason.salesMissing",
};

const CAUSE_KEYS: Readonly<Record<Cause, MessageKey>> = {
  selling_faster: "reorder.why.cause.faster",
  left_without_a_sale: "reorder.why.cause.left",
  no_recent_delivery: "reorder.why.cause.noDelivery",
};

const KIND_KEYS: Readonly<Record<Kind, MessageKey>> = {
  supplier_receipt: "reorder.why.kind.supplierReceipt",
  supplier_return: "reorder.why.kind.supplierReturn",
  transfer_in: "reorder.why.kind.transferIn",
  transfer_out: "reorder.why.kind.transferOut",
  added_by_hand: "reorder.why.kind.added",
  removed_by_hand: "reorder.why.kind.removed",
  taken_off_sale: "reorder.why.kind.takenOffSale",
  put_back_on_sale: "reorder.why.kind.putBackOnSale",
  count_correction: "reorder.why.kind.count",
  erpnext_change: "reorder.why.kind.erpnext",
};

/** Why the stock is not trusted; a reason this Console does not know yet still says it is not. */
export const reasonKey = (reason: string | null): MessageKey =>
  REASON_KEYS[reason as Reason] ?? "reorder.why.reason.other";

/** Whether the list still works out a cover from the figure: not without a record, nor below zero. */
export const listHasCover = (reason: string | null): boolean =>
  reason !== "no_stock_record" && reason !== "negative_stock";

/** The words of the causes this Console knows, in the server's order. */
export const causeKeys = (causes: readonly string[]): MessageKey[] =>
  causes.flatMap((c) => CAUSE_KEYS[c as Cause] ?? []);

export const kindKey = (kind: string): MessageKey =>
  KIND_KEYS[kind as Kind] ?? "reorder.why.kind.other";
