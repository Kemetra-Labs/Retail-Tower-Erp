/**
 * RTV-143 pure rules of Stock › Not selling: the ONE suggestion a row gets, first match wins. No
 * React, no fetch, no figure computed. The words are catalog keys; `link` says which screen helps,
 * and is null when none does or the person may not open it.
 */
import type { MessageKey } from "@/i18n";
import type { NotSellingRow } from "@/lib/not-selling-queries";
import { isTrusted, untrustedReasonKey } from "@/lib/stockWhyLogic";

export interface NotSellingMay {
  /** Stock › Counts is open to this person. */
  counts: boolean;
  /** Refused and held sales are open to this person. */
  heldSales: boolean;
  /** This person may create offers and the shell offers the screen. */
  offers: boolean;
}

type SuggestionLink = "count" | "counts" | "heldSales" | "offer";

export interface Suggestion {
  title: MessageKey;
  /** Why the figure cannot be trusted, or null. */
  reason: MessageKey | null;
  link: SuggestionLink | null;
}

type Reason = NonNullable<NotSellingRow["trust"]["reason"]>;

/**
 * The words and the screen for each reason. A count clears what Reorder counts as countable, and
 * also a missing or unlowered sale: it starts the figure again from the shelf.
 */
const UNTRUSTED: Record<Exclude<Reason, "tracked_product">, [MessageKey, SuggestionLink | null]> = {
  never_counted: ["notSelling.do.count", "count"],
  count_unclear: ["notSelling.do.countAgain", "count"],
  stock_below_zero: ["notSelling.do.count", "count"],
  last_count_not_applied: ["notSelling.do.countAgain", "count"],
  count_waiting_for_approval: ["notSelling.do.approve", "counts"],
  sales_waiting_on_till: ["notSelling.do.waitTill", null],
  sale_held_back: ["notSelling.do.held", "heldSales"],
  erp_movement_not_in_stock: ["notSelling.do.erp", "count"],
  sales_do_not_lower_stock: ["notSelling.do.countSales", "count"],
  sales_not_in_stock: ["notSelling.do.countAgain", "count"],
};

/** A count is opened only at an active store (as Reorder); the others only need the screen. */
function allowed(link: SuggestionLink | null, row: NotSellingRow, may: NotSellingMay) {
  if (link === "count" || link === "counts") {
    return may.counts && row.storeStatus === "active" ? link : null;
  }
  if (link === "heldSales") return may.heldSales ? link : null;
  return link;
}

function untrusted(row: NotSellingRow, may: NotSellingMay): Suggestion {
  const reason = row.trust.reason ?? "";
  const found = Object.hasOwn(UNTRUSTED, reason)
    ? UNTRUSTED[reason as keyof typeof UNTRUSTED]
    : undefined;
  // A reason this build does not know is never read as good news.
  const [title, link] = found ?? ["notSelling.do.shelf", null];
  const why = untrustedReasonKey(reason);
  const usable = allowed(link, row, may);
  if (link === "heldSales" && !usable) {
    // Somebody who cannot open the held sale can still count, where a count is open to them.
    const count = allowed("count", row, may);
    const words = count ? "notSelling.do.heldOwnerCount" : "notSelling.do.heldOwner";
    return { title: words, reason: why, link: count };
  }
  // The words never name a count that has no button.
  if (reason === "erp_movement_not_in_stock" && !usable) {
    return { title: "notSelling.do.erpOwner", reason: why, link: null };
  }
  return { title, reason: why, link: usable };
}

/**
 * An offer is for a product the store sells today, and of which nothing was sold or returned: one
 * that sold and came back is looked at first.
 */
const canOfferRow = (row: NotSellingRow, may: NotSellingMay): boolean =>
  may.offers &&
  row.storeStatus === "active" &&
  row.catalogStatus === "active" &&
  row.soldLines === 0 &&
  row.unitsSold === "0.0000";

export function suggestionOf(row: NotSellingRow, may: NotSellingMay): Suggestion {
  // The server refuses a count of a tracked product, so none is ever offered.
  if (row.trackingMode !== "none" || row.trust.reason === "tracked_product") {
    return { title: "notSelling.do.shelf", reason: "stockWhy.reason.tracked", link: null };
  }
  if (!isTrusted(row.trust)) return untrusted(row, may);
  if (row.askedButUnavailable.events > 0) {
    return { title: "notSelling.do.asked", reason: null, link: allowed("count", row, may) };
  }
  if (row.salesState === "cannot_tell") {
    return { title: "notSelling.do.unit", reason: null, link: null };
  }
  return canOfferRow(row, may)
    ? { title: "notSelling.do.offer", reason: null, link: "offer" }
    : { title: "notSelling.do.look", reason: null, link: null };
}

/**
 * One row per store and product across the pages read. Each page is computed afresh, so a product
 * whose figures changed in between can come back on a later page: it keeps its place and takes the
 * latest answer.
 */
export function latestRows(
  pages: readonly { rows: readonly NotSellingRow[] }[],
): readonly NotSellingRow[] {
  const rows = new Map<string, NotSellingRow>();
  for (const row of pages.flatMap((page) => page.rows)) {
    rows.set(`${row.storeId}/${row.productId}`, row);
  }
  return [...rows.values()];
}
