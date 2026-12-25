/**
 * RTV-133 (RTV-31 slice 6a, part 4): the VAT category a posting intent keeps for each product of its sale. The store's
 * override comes before the product's own; text from before the list (RTV-123) reads as undecided.
 *
 * The api has the same statement (`apps/api/src/catalog/vat-treatment.ts`; the worker cannot import it).
 * `apps/api/test/catalog/vat-treatment.unit.spec.ts` holds the two equal.
 */
import type { PoolClient } from "pg";

/** $1 tenant, $2 store, $3 product ids. */
export const VAT_TREATMENTS_SQL = `SELECT tp.id::text AS "productId",
       CASE WHEN COALESCE(spo.tax_category, tp.tax_category) IN ('standard', 'zero_rated', 'exempt', 'other')
            THEN COALESCE(spo.tax_category, tp.tax_category) ELSE 'unclassified' END AS treatment
  FROM tenant_products tp
  LEFT JOIN store_product_overrides spo
    ON spo.tenant_id = tp.tenant_id AND spo.product_id = tp.id AND spo.store_id = $2::uuid AND spo.retired_at IS NULL
 WHERE tp.tenant_id = $1::uuid AND tp.id = ANY($3::uuid[])`;

type Queryable = Pick<PoolClient, "query">;

/** Two arrays of one length, for `unnest`: a product and its category. */
export interface VatTreatments {
  readonly productIds: string[];
  readonly treatments: string[];
}

/**
 * The category each product has at the store now. Pins `app.current_store` (transaction-local): without it the
 * override rows are hidden by RLS (0011) and a branch's own category would be missed without a sign.
 */
export async function readVatTreatments(
  client: Queryable,
  input: { readonly tenantId: string; readonly storeId: string; readonly productIds: readonly string[] },
): Promise<VatTreatments> {
  if (input.productIds.length === 0) return { productIds: [], treatments: [] };
  await client.query("SELECT set_config('app.current_store', $1, true)", [input.storeId]);
  const r = await client.query<{ productId: string; treatment: string }>(VAT_TREATMENTS_SQL, [
    input.tenantId,
    input.storeId,
    input.productIds,
  ]);
  return { productIds: r.rows.map((x) => x.productId), treatments: r.rows.map((x) => x.treatment) };
}
