import { inventoryPath, isProductId } from "@/catalog-core/catalogDetailLogic";
import { canWriteCatalog } from "@/catalog-core/productFormLogic";
import { canWriteOverrides } from "@/catalog-core/storeOverrideLogic";
import type { CatalogMoney, CatalogProduct } from "@/lib/catalog-queries";
import { allowedLink } from "../links";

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

/** The deep link of one product's page, a child of the workspace. */
export const productPath = (productId: string): string =>
  `${PRODUCTS_BASE}/product/${encodeURIComponent(productId)}`;

/**
 * RT-1740 (S2) the store values drawer belongs to the product page, which already holds the one
 * detail read: its open state is this search param, so the inspector can link straight to it
 * without a request of its own (the row it holds has no raw override values).
 */
export const STORE_VALUES_PARAM = "panel";
export const STORE_VALUES_VALUE = "stores";
/** RT-1741 (S3a) the product edit sheet: the same param, so one panel is open at a time. */
export const EDIT_VALUE = "edit";

/** The product page with its store values drawer open. */
export const storeValuesPath = (productId: string): string =>
  `${productPath(productId)}?${STORE_VALUES_PARAM}=${STORE_VALUES_VALUE}`;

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

/** The two routes of S1: the catalog list (default) and one product's page. */
export type ProductsView = "catalog" | "product";

export function viewOf(urlView: string | undefined): ProductsView {
  return urlView === "product" ? "product" : "catalog";
}

/** A product route id the API would refuse (not a UUID) reads as "not available", with no request. */
export const readableProductId = (id: string | undefined): string | null =>
  isProductId(id) ? id : null;

export type LinkKey = "import" | "brands" | "unmatched";

/** The workspace's "In the current console" links: import, brands and unmatched barcodes. */
export function workspaceLinks(allowed: ReadonlySet<string>): Array<[string, LinkKey]> {
  const all: Array<[string, LinkKey]> = [
    ["/catalog/import", "import"],
    ["/catalog/brands", "brands"],
    ["/unknown-items", "unmatched"],
  ];
  return all.filter(([to]) => allowed.has(to));
}

export type ProductLinkKey = "identifiers" | "storeValues" | "stock";

interface ProductLinkInput {
  role: string | null | undefined;
  productId: string;
  retired: boolean;
  /** The store in scope; null for All stores / My stores. */
  storeId: string | null;
  allowed: ReadonlySet<string>;
}

/**
 * The product page's links to the current console. A retired product gets no write link. Edit and
 * retire are on the page itself since RT-1741 (S3a). Identifiers are owner and tenant admin only
 * (as the current page); store values are
 * every role that may set a store's values; stock detail needs a store in scope and the inventory
 * read role. Each is offered only when its nav parent is open to this person.
 */
export function productLinks(p: Readonly<ProductLinkInput>): Array<[string, ProductLinkKey]> {
  const detail = `/catalog/products/${encodeURIComponent(p.productId)}`;
  const writer = canWriteCatalog(p.role) && !p.retired;
  const candidates: Array<[string | null, ProductLinkKey]> = [
    [writer ? `${detail}#catalog-detail-identifiers` : null, "identifiers"],
    [
      canWriteOverrides(p.role) && !p.retired ? `${detail}#catalog-detail-overrides` : null,
      "storeValues",
    ],
    [inventoryPath(p.role, p.storeId, p.productId), "stock"],
  ];
  return candidates.flatMap(([to, key]) => {
    const ok = allowedLink(to ?? undefined, p.allowed);
    return ok ? [[ok, key] as [string, ProductLinkKey]] : [];
  });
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
