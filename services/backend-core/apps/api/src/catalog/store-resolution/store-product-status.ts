/**
 * RTV-143 — what the catalog says today of named store × product pairs: the product's name, tracking mode and whether it
 * is still on offer. Unlike `availableStoreProducts` no pair is dropped: a retired, inactive or switched-off product can
 * still hold stock, and the inventory not-selling read lists it with its status.
 *
 * The status is the first that applies: retired, inactive in the Tenant Catalog, switched off by the store's override (a
 * retired override is ignored, as `store-product-resolution.ts`), else active.
 *
 * Runs on the caller's tenant-scoped client. It sets `app.current_store` to the tenant-wide sentinel `*` (0011),
 * transaction-local, so the override rows of every named store are visible; the explicit pair predicate bounds them.
 */
import type { PoolClient } from "pg";

/** One pair's catalog facts. */
export interface StoreProductStatus {
  readonly storeId: string;
  readonly productId: string;
  readonly productName: string;
  readonly trackingMode: "none" | "batch" | "serial";
  readonly catalogStatus: "active" | "not_at_store" | "inactive" | "retired";
}

const STATUS_SQL = `
  SELECT p.store_id::text AS "storeId", p.product_id::text AS "productId", tp.name AS "productName",
         tp.tracking_mode AS "trackingMode",
         CASE WHEN tp.retired_at IS NOT NULL THEN 'retired'
              WHEN NOT tp.is_active THEN 'inactive'
              WHEN NOT COALESCE(spo.is_active, tp.is_active) THEN 'not_at_store'
              ELSE 'active' END AS "catalogStatus"
    FROM unnest($2::uuid[], $3::uuid[]) AS p(store_id, product_id)
    JOIN tenant_products tp ON tp.tenant_id = $1::uuid AND tp.id = p.product_id
    LEFT JOIN store_product_overrides spo
      ON spo.tenant_id = $1::uuid AND spo.store_id = p.store_id AND spo.product_id = p.product_id
     AND spo.retired_at IS NULL`;

/** The catalog facts of each of `pairs` whose product is the tenant's, in no particular order. */
export async function storeProductStatuses(
  client: PoolClient,
  tenantId: string,
  pairs: readonly { readonly storeId: string; readonly productId: string }[],
): Promise<StoreProductStatus[]> {
  if (pairs.length === 0) return [];
  await client.query("SELECT set_config('app.current_store', '*', true)");
  const r = await client.query<StoreProductStatus>(STATUS_SQL, [
    tenantId,
    pairs.map((p) => p.storeId),
    pairs.map((p) => p.productId),
  ]);
  return r.rows;
}
