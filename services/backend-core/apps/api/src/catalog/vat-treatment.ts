/**
 * RTV-133 (RTV-31 slice 6a, part 4): the VAT category a posting intent keeps for each product of its sale. The store's
 * override comes before the product's own; text from before the list (RTV-123) reads as undecided.
 *
 * The worker has the same statement (`apps/worker/src/catalog/vat-treatment.ts`; it cannot import this one).
 * `test/catalog/vat-treatment.unit.spec.ts` holds the two equal.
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

/** The categories a sale line can be posted with; `other` and `unclassified` are refused by the Connector. */
const POSTABLE = `('standard', 'zero_rated', 'exempt')`;

/** Products with no category that can be posted, by why. One product can count in both, through two branches. */
export interface ProductsWithoutVatCategory {
  readonly undecided: number;
  readonly otherRate: number;
}

/**
 * How many products some live branch carries (active there, not retired; a price is not asked for) without a category
 * that can be posted. Sets `app.current_store` to the tenant-wide sentinel `*` (0011), transaction-local, to see every
 * branch's overrides.
 */
export async function countProductsWithoutVatCategory(
  client: Queryable,
  tenantId: string,
  liveStoreIds: readonly string[],
): Promise<ProductsWithoutVatCategory> {
  await client.query("SELECT set_config('app.current_store', '*', true)");
  const r = await client.query<{ undecided: number; otherRate: number }>(
    `SELECT count(DISTINCT x.id) FILTER (WHERE x.category <> 'other')::int AS undecided,
            count(DISTINCT x.id) FILTER (WHERE x.category = 'other')::int AS "otherRate"
       FROM (SELECT tp.id, COALESCE(spo.tax_category, tp.tax_category) AS category
               FROM tenant_products tp
              CROSS JOIN unnest($2::uuid[]) AS st(id)
               LEFT JOIN store_product_overrides spo
                 ON spo.tenant_id = tp.tenant_id AND spo.product_id = tp.id AND spo.store_id = st.id AND spo.retired_at IS NULL
              WHERE tp.tenant_id = $1::uuid AND tp.retired_at IS NULL AND COALESCE(spo.is_active, tp.is_active)) x
      WHERE x.category NOT IN ${POSTABLE}`,
    [tenantId, liveStoreIds],
  );
  return r.rows[0]!;
}
