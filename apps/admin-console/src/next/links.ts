/**
 * RT-1733 / RT-1735: a VNext link into the current console is offered only when the existing nav
 * model already lets this person open that screen (`allowedPaths`). VNext adds no permission of its
 * own. A deeper page has no nav entry of its own, so it is checked against its nav parent first.
 */

/** The nav entry a deeper page opens from: a device page from Devices, a product's pages from Products. */
function rootOf(to: string): string {
  if (to.startsWith("/devices/")) return "/devices";
  // RT-1750: the device pages moved to VNext Stores & team; they open where Devices does.
  if (to.startsWith("/next/network/devices") || to.startsWith("/next/network/pairing"))
    return "/devices";
  // RTV-44: a store page (with its time zone panel) opens where Stores does.
  if (to.startsWith("/next/network/stores")) return "/stores";
  if (to.startsWith("/erp-connection/")) return "/erp-connection";
  // RT-1787: the Books Links view replaces the mappings screen and opens where it does.
  if (to.startsWith("/next/books/links")) return "/erp-connection";
  if (to.startsWith("/product-reconciliation/")) return "/product-reconciliation";
  // RT-1735: a product's stock detail is a child of Inventory; its edit and detail pages of Products.
  if (to.startsWith("/inventory/stores/")) return "/inventory";
  if (to.startsWith("/catalog/products/")) return "/catalog/products";
  return to.split(/[?#]/)[0] ?? to;
}

/** The destination a link may use only when the existing nav model offers it to this person. */
export function allowedLink(to: string | undefined, allowed: ReadonlySet<string>): string | null {
  if (!to) return null;
  return allowed.has(rootOf(to)) || allowed.has(to) ? to : null;
}
