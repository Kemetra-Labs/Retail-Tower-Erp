/**
 * RT-1840 — which of the named store × product pairs a store carries, with each product's name: the catalog's port for
 * the inventory reorder suggestions (`inventory/reorder-suggestions.yaml`).
 *
 * The rule is the low-stock read's evaluated-pair rule (RT-1055 LS-1; `inventory/low-stock/low-stock.service.ts`): the
 * product is not retired and `is_active` in the Tenant Catalog, and it is available at the store (Tenant ⊕ Store
 * Override `is_active`, the `store-product-resolution.ts` resolution, ignoring a retired override). Price is NOT part of
 * the rule: an unpriced product still holds stock and still needs reordering.
 *
 * Runs on the caller's tenant-scoped client. It sets `app.current_store` to the tenant-wide sentinel `*` (0011),
 * transaction-local, so the override rows of every named store are visible; the explicit pair predicate bounds them.
 */
import type { PoolClient } from "pg";

/** One carried pair. */
interface AvailableStoreProduct {
  readonly storeId: string;
  readonly productId: string;
  readonly productName: string;
  /** RTV-86: the product's low-stock level at the store (the store's own, else the tenant's); null when neither is set. */
  readonly reorderLevel: string | null;
}

const AVAILABLE_SQL = `
  SELECT p.store_id::text AS "storeId", p.product_id::text AS "productId", tp.name AS "productName",
         (SELECT psl.reorder_level::text
            FROM product_stock_levels psl
           WHERE psl.tenant_id = $1::uuid AND psl.product_id = p.product_id AND psl.retired_at IS NULL
             AND (psl.store_id = p.store_id OR psl.store_id IS NULL)
           ORDER BY psl.store_id NULLS LAST
           LIMIT 1) AS "reorderLevel"
    FROM unnest($2::uuid[], $3::uuid[]) AS p(store_id, product_id)
    JOIN tenant_products tp
      ON tp.tenant_id = $1::uuid AND tp.id = p.product_id AND tp.retired_at IS NULL AND tp.is_active
    LEFT JOIN store_product_overrides spo
      ON spo.tenant_id = $1::uuid AND spo.store_id = p.store_id AND spo.product_id = p.product_id
     AND spo.retired_at IS NULL
   WHERE COALESCE(spo.is_active, tp.is_active)
   ORDER BY p.store_id, p.product_id`;

/** The carried pairs among `pairs` (duplicates read once), ordered by store then product. */
export async function availableStoreProducts(
  client: PoolClient,
  tenantId: string,
  pairs: readonly { readonly storeId: string; readonly productId: string }[],
): Promise<AvailableStoreProduct[]> {
  if (pairs.length === 0) return [];
  await client.query("SELECT set_config('app.current_store', '*', true)");
  const unique = new Map<string, { readonly storeId: string; readonly productId: string }>();
  for (const pair of pairs) unique.set(`${pair.storeId}|${pair.productId}`, pair);
  const list = [...unique.values()];
  const r = await client.query<AvailableStoreProduct>(AVAILABLE_SQL, [
    tenantId,
    list.map((p) => p.storeId),
    list.map((p) => p.productId),
  ]);
  return r.rows;
}
