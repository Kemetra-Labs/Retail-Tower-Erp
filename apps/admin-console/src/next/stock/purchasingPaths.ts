import type { PostingStatus } from "@/lib/purchasing-queries";
import type { PillKind } from "../ui";

/**
 * RT-1759 (W6a) Stock > Purchasing in VNext: goods receipts and returns to a supplier, per store, on
 * the classic purchasing reads and keyed creates (RT-1693). Store roles use it
 * (`canUseStorePurchasing`); the API stays the authority over each store. RT-1760 (W6b): the
 * tenant's suppliers, which every store role reads and owners and tenant admins add and edit
 * (`canManagePurchasing`). Supplier invoices and payments stay on the current console (D1) until
 * Books (RT-1746).
 */

export const PURCHASING_SECTIONS = ["orders", "receipts", "returns", "suppliers"] as const;
export type PurchasingSection = (typeof PURCHASING_SECTIONS)[number];

export const RECEIPT_NEW_PANEL = "receipt-new";
export const RETURN_NEW_PANEL = "return-new";
export const SUPPLIER_NEW_PANEL = "supplier-new";

/** RTV-59: a new order, one order, and receiving against it (the id is part of the value). */
export const ORDER_NEW_PANEL = "order-new";
const ORDER_PREFIX = "order:";
const ORDER_RECEIVE_PREFIX = "order-receive:";
export const orderPanel = (orderId: string): string => `${ORDER_PREFIX}${orderId}`;
export const orderReceivePanel = (orderId: string): string => `${ORDER_RECEIVE_PREFIX}${orderId}`;

/** The order an order panel value names, and whether it is the receive; null for other values. */
export function orderPanelOf(value: string | null): { orderId: string; receive: boolean } | null {
  for (const prefix of [ORDER_PREFIX, ORDER_RECEIVE_PREFIX]) {
    const orderId = value?.startsWith(prefix) ? value.slice(prefix.length) : "";
    if (orderId) return { orderId, receive: prefix === ORDER_RECEIVE_PREFIX };
  }
  return null;
}

export const isOrderPanel = (value: string): boolean =>
  value === ORDER_NEW_PANEL || orderPanelOf(value) !== null;
const SUPPLIER_EDIT_PREFIX = "supplier-edit:";

/** RT-1760: the edit panel of one supplier (the id is part of the value: its own draft and focus). */
export const supplierEditPanel = (supplierId: string): string =>
  `${SUPPLIER_EDIT_PREFIX}${supplierId}`;

/** The supplier id an edit panel value names, or null for any other value. */
export function supplierEditIdOf(value: string | null): string | null {
  if (!value?.startsWith(SUPPLIER_EDIT_PREFIX)) return null;
  // An edit link without an id names no supplier: never read as the add form.
  return value.slice(SUPPLIER_EDIT_PREFIX.length) || null;
}

/** Whether a `?panel` value is one of the suppliers section's forms. */
export const isSupplierPanel = (value: string): boolean =>
  value === SUPPLIER_NEW_PANEL || supplierEditIdOf(value) !== null;

/** RT-1814: add a supplier from an empty receipt (the link's history state says to come back). */
export function addSupplierHref(storeId: string): string {
  const q = new URLSearchParams({ panel: SUPPLIER_NEW_PANEL });
  if (storeId) q.set("store", storeId);
  return `/next/stock/purchasing/suppliers?${q}`;
}

const FROM_RECEIPT = "rtFromReceipt";

/**
 * The link's history state: a pushed panel entry (its Cancel, Escape or Back returns to the receipt)
 * marked as opened from the receipt. Only that entry returns after a save; the URL carries nothing,
 * so a pasted, reloaded-in-a-new-tab or later ordinary add stays on Suppliers.
 */
export const fromReceiptState = (pushed: Readonly<Record<string, boolean>>) => ({
  ...pushed,
  [FROM_RECEIPT]: true,
});

export function cameFromReceipt(state: unknown): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    (state as Record<string, unknown>)[FROM_RECEIPT] === true
  );
}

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
