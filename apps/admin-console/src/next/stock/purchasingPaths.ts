import type { PostingStatus } from "@/lib/purchasing-queries";
import type { PillKind } from "../ui";

/**
 * RT-1759 (W6a) Stock > Purchasing in VNext: goods receipts and returns to a supplier, per store, on
 * the classic purchasing reads and keyed creates (RT-1693). Store roles use it
 * (`canUseStorePurchasing`); the API stays the authority over each store. Supplier invoices and
 * payments stay on the current console (D1) until Books (RT-1746).
 */

export const PURCHASING_SECTIONS = ["receipts", "returns"] as const;
export type PurchasingSection = (typeof PURCHASING_SECTIONS)[number];

export const RECEIPT_NEW_PANEL = "receipt-new";
export const RETURN_NEW_PANEL = "return-new";

/** The section in the URL: none opens receipts; anything else is not a page. */
export function sectionOf(item: string | undefined): PurchasingSection | null {
  if (item === undefined) return "receipts";
  return (PURCHASING_SECTIONS as readonly string[]).includes(item)
    ? (item as PurchasingSection)
    : null;
}

export function purchasingPath(section: PurchasingSection): string {
  return `/next/stock/purchasing/${section}`;
}

const POSTING_PILLS: Readonly<Record<PostingStatus, PillKind>> = {
  posted: "ok",
  pending: "info",
  not_enabled: "unknown",
  failed: "warn",
  rejected: "crit",
};

export function postingPill(status: string): PillKind {
  return Object.hasOwn(POSTING_PILLS, status)
    ? (POSTING_PILLS[status as PostingStatus] as PillKind)
    : "crit";
}

/**
 * The store a list and its creates use: the one chosen in the URL (`?store=`) when it is one of the
 * caller's stores, else the shell's active store, else the first. Empty when the caller has none.
 */
export function chosenStore(
  rows: readonly { id: string }[],
  fromUrl: string | null,
  active: string | null,
): string {
  const has = (id: string | null): id is string => Boolean(id && rows.some((r) => r.id === id));
  if (has(fromUrl)) return fromUrl;
  if (has(active)) return active;
  return rows[0]?.id ?? "";
}
