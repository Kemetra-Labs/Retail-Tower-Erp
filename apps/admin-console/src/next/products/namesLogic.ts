import { UUID_PATTERN } from "@/lib/backend-envelope";
import { PRODUCTS_BASE } from "./logic";

/**
 * Pure rules the Brands (RT-1743) and Categories (RTV-165) views share. No React, no fetch.
 *
 *   - Each list is the tenant's whole non-retired set (the contract does not page it), so a search
 *     over the loaded list is honest and a count of it is the real count.
 *   - Forms open in the workspace's one `?panel`: `<prefix>-new`, `<prefix>-rename:<id>` and, for
 *     categories, `<prefix>-retire:<id>` (the id is part of the value, so a draft and a focus return
 *     belong to that row only).
 *   - A row's products are the Catalog with its existing filter (`?brand=` or `?category=`).
 */

export function panelValues(prefix: string) {
  const idAfter = (head: string) => (value: string | null) =>
    value?.startsWith(head) ? value.slice(head.length) : null;
  return {
    newValue: `${prefix}-new`,
    renameValue: (id: string) => `${prefix}-rename:${id}`,
    renameIdOf: idAfter(`${prefix}-rename:`),
    retireValue: (id: string) => `${prefix}-retire:${id}`,
    retireIdOf: idAfter(`${prefix}-retire:`),
  };
}

export type PanelValues = ReturnType<typeof panelValues>;

/** The Catalog filtered to one row; an id the filter would refuse opens the unfiltered Catalog. */
export const filteredProductsPath = (param: "brand" | "category", id: string): string =>
  UUID_PATTERN.test(id) ? `${PRODUCTS_BASE}?${param}=${id.toLowerCase()}` : PRODUCTS_BASE;

/** A local search: every row whose name contains the text, ignoring case and outer spaces. */
export function filterByName<T extends { name: string }>(rows: readonly T[], query: string): T[] {
  const q = query.trim().toLocaleLowerCase();
  if (q === "") return [...rows];
  return rows.filter((r) => r.name.toLocaleLowerCase().includes(q));
}
