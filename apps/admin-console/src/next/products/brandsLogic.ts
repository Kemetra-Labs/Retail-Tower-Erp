import type { CatalogBrand } from "@/lib/brand-queries";
import { PRODUCTS_BASE } from "./logic";
import { filterByName, filteredProductsPath, panelValues } from "./namesLogic";

/** RT-1743 (S5) the Brands view's own values; the shared rules are in `namesLogic`. */

export const BRANDS_PATH = `${PRODUCTS_BASE}/brands`;
export const BRAND_PANELS = panelValues("brand");
export const BRAND_NEW = BRAND_PANELS.newValue;
export const renameValue = BRAND_PANELS.renameValue;
export const renameIdOf = BRAND_PANELS.renameIdOf;

/** Whether a `?panel` value is one of this view's forms (it shows only for a role that manages). */
export const isBrandPanel = (value: string): boolean =>
  value === BRAND_NEW || renameIdOf(value) !== null;

export const brandProductsPath = (brandId: string): string =>
  filteredProductsPath("brand", brandId);

/** The brand a rename value names in the loaded list (ids compared without case). */
export function brandById(
  brands: readonly CatalogBrand[],
  brandId: string | null,
): CatalogBrand | undefined {
  if (brandId === null) return undefined;
  const id = brandId.toLowerCase();
  return brands.find((b) => b.brandId.toLowerCase() === id);
}

export const filterBrands = (brands: readonly CatalogBrand[], query: string): CatalogBrand[] =>
  filterByName(brands, query);

/** How a failed list read is shown (the workspace's FailureView kinds). */
export function brandReadKind(status: number): string {
  if (status === 404) return "not-found";
  if (status === 401) return "session";
  return "failed";
}
