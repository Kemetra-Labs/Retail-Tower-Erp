import type { CatalogMoney, CatalogProduct, CatalogProductDetail } from "@/lib/catalog-queries";
import { code128CompactModules } from "@/lib/code128";
import { currencyDigits } from "@/lib/voucherLogic";

/**
 * RTV-160 pure rules of the shelf labels. A label shows the server's resolved price of one store,
 * the price its till charges; nothing is calculated or rounded here. A product the till of that
 * store would not sell, or has no barcode there, gets no label and is listed with the reason.
 */

export type LayoutId = "a4" | "roll";

export interface Layout {
  id: LayoutId;
  /** Labels on one printed page. */
  perPage: number;
  /** The width the bars may fill: the label less its padding. */
  barsMm: number;
}

/** A4: 3 by 8 labels of 70 by 37 mm. Roll: one 50 by 30 mm label to a page. */
export const LAYOUTS: Record<LayoutId, Layout> = {
  a4: { id: "a4", perPage: 24, barsMm: 64 },
  roll: { id: "roll", perPage: 1, barsMm: 46 },
};

/** The narrowest bar a shop scanner and a 203 dpi label printer are trusted with. */
const MIN_MODULE_MM = 0.25;
/** Blank modules each side of the bars. */
const QUIET_MODULES = 10;

/** The bars of a label, or null when the code cannot be drawn readably: the number is shown then. */
export function labelBars(code: string, layout: Layout): string | null {
  const modules = code128CompactModules(code);
  if (modules === null) return null;
  return (modules.length + QUIET_MODULES * 2) * MIN_MODULE_MM <= layout.barsMm ? modules : null;
}

export type SkipReason = "noPrice" | "badPrice" | "off" | "noBarcode" | "unread";

/** More decimals than the currency has: the till cannot charge it, so it does not sell the product. */
function chargeable(price: CatalogMoney): boolean {
  const fraction = price.amount.split(".")[1] ?? "";
  return !/[1-9]/.test(fraction.slice(currencyDigits(price.currencyCode)));
}

/** The price to print from a product read with the store, or why none is printed. */
export function shelfPrice(
  product: CatalogProduct,
): { price: CatalogMoney } | { reason: SkipReason } {
  const view = product.storeView;
  if (!view) return { reason: "unread" };
  if (!view.effectiveActive) return { reason: "off" };
  if (!view.effectivePrice) return { reason: "noPrice" };
  if (!chargeable(view.effectivePrice)) return { reason: "badPrice" };
  return { price: view.effectivePrice };
}

/** The barcode to print at this store: the product's own, else the first one only this store has. */
export function storeBarcode(detail: CatalogProductDetail, storeId: string): string | null {
  const barcodes = detail.identifiers.filter((i) => i.identifierType === "barcode");
  const own =
    barcodes.find((i) => i.storeId === null) ??
    barcodes.find((i) => i.storeId?.toLowerCase() === storeId.toLowerCase());
  return own?.value ?? null;
}

export const MAX_COPIES = 99;
/** Each chosen product is read again before the preview, so the list is kept short. */
export const MAX_PRODUCTS = 60;

export interface Chosen {
  product: CatalogProduct;
  copies: number;
}

export const clampCopies = (typed: number): number =>
  Number.isFinite(typed) ? Math.min(MAX_COPIES, Math.max(1, Math.trunc(typed))) : 1;

export interface Label {
  productId: string;
  name: string;
  price: CatalogMoney;
  barcode: string;
  copies: number;
}

interface Skipped {
  productId: string;
  name: string;
  reason: SkipReason;
}

export interface Sheet {
  labels: Label[];
  skipped: Skipped[];
  readAt: number;
}

/** Every copy of every label, cut into printed pages. */
export function pagesOf(labels: readonly Label[], layout: Layout): Label[][] {
  const all = labels.flatMap((label) => Array.from({ length: label.copies }, () => label));
  const pages: Label[][] = [];
  for (let i = 0; i < all.length; i += layout.perPage) pages.push(all.slice(i, i + layout.perPage));
  return pages;
}
