import { UUID_PATTERN } from "@/lib/backend-envelope";
import type { CatalogBrand } from "@/lib/brand-queries";
import { PRODUCTS_BASE } from "./logic";

/**
 * RT-1743 (S5) pure rules of the Brands view. No React, no fetch.
 *
 *   - The list is the tenant's whole non-retired set (the contract does not page it), so a search
 *     over the loaded list is honest and a count of it is the real count.
 *   - Create and rename open in the workspace's one `?panel`: `brand-new`, and
 *     `brand-rename:<brandId>` (the id is part of the value, so a draft and a focus return belong to
 *     that brand only).
 *   - A brand's products are the Catalog with its existing brand filter (`?brand=<brandId>`).
 */

export const BRANDS_PATH = `${PRODUCTS_BASE}/brands`;
export const BRAND_NEW = "brand-new";
const RENAME_PREFIX = "brand-rename:";

export const renameValue = (brandId: string): string => `${RENAME_PREFIX}${brandId}`;

/** The brand id a rename panel value names, or null for any other value. */
export function renameIdOf(value: string | null): string | null {
  if (!value?.startsWith(RENAME_PREFIX)) return null;
  return value.slice(RENAME_PREFIX.length);
}

/** Whether a `?panel` value is one of this view's forms (it shows only for a role that manages). */
export const isBrandPanel = (value: string): boolean =>
  value === BRAND_NEW || renameIdOf(value) !== null;

/** The Catalog filtered to one brand; an id the filter would refuse opens the unfiltered Catalog. */
export const brandProductsPath = (brandId: string): string =>
  UUID_PATTERN.test(brandId) ? `${PRODUCTS_BASE}?brand=${brandId.toLowerCase()}` : PRODUCTS_BASE;

/** The brand a rename value names in the loaded list (ids compared without case). */
export function brandById(
  brands: readonly CatalogBrand[],
  brandId: string | null,
): CatalogBrand | undefined {
  if (brandId === null) return undefined;
  const id = brandId.toLowerCase();
  return brands.find((b) => b.brandId.toLowerCase() === id);
}

/** A local search: every brand whose name contains the text, ignoring case and outer spaces. */
export function filterBrands(brands: readonly CatalogBrand[], query: string): CatalogBrand[] {
  const q = query.trim().toLocaleLowerCase();
  if (q === "") return [...brands];
  return brands.filter((b) => b.name.toLocaleLowerCase().includes(q));
}

/** How a failed list read is shown (the workspace's FailureView kinds). */
export function brandReadKind(status: number): string {
  if (status === 404) return "not-found";
  if (status === 401) return "session";
  return "failed";
}
