import { PRODUCTS_BASE } from "./logic";
import { filteredProductsPath, panelValues } from "./namesLogic";

/** RTV-165 the Categories view's own values; the shared rules are in `namesLogic`. */

export const CATEGORIES_PATH = `${PRODUCTS_BASE}/categories`;
export const CATEGORY_PANELS = panelValues("category");

export const categoryProductsPath = (categoryId: string): string =>
  filteredProductsPath("category", categoryId);
