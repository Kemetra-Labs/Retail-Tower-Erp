import type { MessageKey } from "@/i18n";

/**
 * RTV-125 the tax categories a product can have: the fixed list Backend-Core keeps (RTV-123,
 * `TaxCategory` of `console-catalog.yaml`). A product saved before the list may still hold other
 * text. The Console never guesses what such text means: it reads as `unclassified`, "not decided
 * yet", as the server's own filter and counts do.
 */
export const TAX_CATEGORIES = [
  "standard",
  "zero_rated",
  "exempt",
  "other",
  "unclassified",
] as const;
export type TaxCategory = (typeof TAX_CATEGORIES)[number];

export function isTaxCategory(value: string): value is TaxCategory {
  return (TAX_CATEGORIES as readonly string[]).includes(value);
}

/** The category a stored value stands for; text outside the list is undecided. */
export function taxCategoryOf(stored: string): TaxCategory {
  return isTaxCategory(stored) ? stored : "unclassified";
}

const LABEL_KEYS: Record<TaxCategory, MessageKey> = {
  standard: "catalog.tax.standard",
  zero_rated: "catalog.tax.zeroRated",
  exempt: "catalog.tax.exempt",
  other: "catalog.tax.other",
  unclassified: "catalog.tax.unclassified",
};

export function taxCategoryKey(stored: string): MessageKey {
  return LABEL_KEYS[taxCategoryOf(stored)];
}
