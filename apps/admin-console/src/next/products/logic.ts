import { inventoryPath, isProductId } from "@/catalog-core/catalogDetailLogic";
import type { CatalogMoney, CatalogProduct } from "@/lib/catalog-queries";
import { allowedLink } from "../links";
import { PANEL_PARAM } from "../panel/param";

/**
 * RT-1735 pure rules of the Products workspace, slice S1 (RT-1734 design, D1 to D8). No React, no
 * fetch, so the tests pin them directly.
 *
 *   - S1 is read-only. Every write (edit, retire, identifiers, store values, import, brands,
 *     unmatched barcodes) stays on the current console, as a link offered only to a role the
 *     current console would let use it, and only when the nav model offers the screen.
 *   - A value is the server's: the tenant's own, or the store's resolved `storeView` when a store
 *     is in scope. Nothing here resolves `override ?? tenant`, and no total is inferred.
 */

export const PRODUCTS_BASE = "/next/products";
/** RTV-160 the shelf labels view. */
export const LABELS_PATH = `${PRODUCTS_BASE}/labels`;

/** The deep link of one product's page, a child of the workspace. */
export const productPath = (productId: string): string =>
  `${PRODUCTS_BASE}/product/${encodeURIComponent(productId)}`;

/**
 * RT-1740 (S2) the store values drawer belongs to the product page, which already holds the one
 * detail read: its open state is the shared panel search param (`PANEL_PARAM`), so the inspector
 * can link straight to it without a request of its own (the row it holds has no raw override values).
 */
export const STORE_VALUES_VALUE = "stores";
/** RT-1741 (S3a) the product edit sheet: the same param, so one panel is open at a time. */
export const EDIT_VALUE = "edit";
/** RTV-124 the default price sheet. */
export const PRICE_VALUE = "price";
/** RT-1741 (S3b) `?panel=codes`: the add-code sheet. */
export const CODES_VALUE = "codes";

/** The product page with its store values drawer open. */
export const storeValuesPath = (productId: string): string =>
  `${productPath(productId)}?${PANEL_PARAM}=${STORE_VALUES_VALUE}`;

/**
 * The stores the detail names, the store in scope first, the rest in the server's order. Only
 * stores present in the response are listed; nothing is added or inferred.
 */
export function orderStores<T extends { storeId: string }>(
  stores: readonly T[],
  activeStoreId: string | null,
): T[] {
  if (!activeStoreId) return [...stores];
  const active = activeStoreId.toLowerCase();
  const first = stores.filter((s) => s.storeId.toLowerCase() === active);
  return [...first, ...stores.filter((s) => s.storeId.toLowerCase() !== active)];
}

/** The tracking-profile read is owner and tenant admin only (any other role is refused). */
export const canReadTrackingProfile = (role: string | null | undefined): boolean =>
  role === "owner" || role === "tenant_admin";

/**
 * The routes: the catalog list (default), one product's page, (RT-1742, S4) unmatched barcodes,
 * (RT-1743, S5) brands, (RTV-165) categories and (RTV-160) shelf labels.
 */
export type ProductsView = "catalog" | "product" | "unmatched" | "brands" | "categories" | "labels";

const URL_VIEWS: readonly ProductsView[] = [
  "product",
  "unmatched",
  "brands",
  "categories",
  "labels",
];

export function viewOf(urlView: string | undefined): ProductsView {
  return URL_VIEWS.find((view) => view === urlView) ?? "catalog";
}

/** A product route id the API would refuse (not a UUID) reads as "not available", with no request. */
export const readableProductId = (id: string | undefined): string | null =>
  isProductId(id) ? id : null;

export type LinkKey = "import";

/**
 * The workspace's "In the current console" links: import. Unmatched barcodes (RT-1742, S4) and
 * brands (RT-1743, S5) are views of the workspace.
 */
export function workspaceLinks(allowed: ReadonlySet<string>): Array<[string, LinkKey]> {
  const all: Array<[string, LinkKey]> = [["/catalog/import", "import"]];
  return all.filter(([to]) => allowed.has(to));
}

export type ProductLinkKey = "stock";

interface ProductLinkInput {
  role: string | null | undefined;
  productId: string;
  /** The store in scope; null for All stores / My stores. */
  storeId: string | null;
  allowed: ReadonlySet<string>;
}

/**
 * The product page's links to the current console. Since RT-1741 every catalog write (edit, retire,
 * identifiers, store values) is on the page itself, so only stock detail is left: it needs a store
 * in scope and the inventory read role, and is offered only when its nav parent is open to this
 * person. Stock stays readable for a retired product.
 */
export function productLinks(p: Readonly<ProductLinkInput>): Array<[string, ProductLinkKey]> {
  const ok = allowedLink(inventoryPath(p.role, p.storeId, p.productId) ?? undefined, p.allowed);
  return ok ? [[ok, "stock"]] : [];
}

/**
 * The price a row shows: with a store in scope the server's resolved store price, else the tenant
 * default. `undefined` storeView with a store in scope is "not known", never the tenant price.
 */
export function rowPrice(
  product: CatalogProduct,
  storeInScope: boolean,
): { known: boolean; money: CatalogMoney | null } {
  if (!storeInScope) return { known: true, money: product.defaultPrice };
  if (!product.storeView) return { known: false, money: null };
  return { known: true, money: product.storeView.effectivePrice };
}

/** The product's code shown in a row: its primary SKU, else its primary barcode, else none. */
export function rowCode(product: Pick<CatalogProduct, "primarySku" | "primaryBarcode">): {
  kind: "sku" | "barcode" | "none";
  value: string;
} {
  if (product.primarySku) return { kind: "sku", value: product.primarySku };
  if (product.primaryBarcode) return { kind: "barcode", value: product.primaryBarcode };
  return { kind: "none", value: "" };
}
