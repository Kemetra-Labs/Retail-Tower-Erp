/**
 * RT-1485 PR-16a-2a — read-only reads of the legacy price columns for the Pricing legacy import
 * (spec 044 §4.2, §4.3, §4.5), on the caller's client inside its tenant transaction (RLS). The
 * catalog module owns `tenant_products`, `store_product_overrides`, `price_history` and
 * `catalog_change_log`, so Pricing asks here instead of naming the tables. Nothing here writes; the R1 rollback's locks and its reverse projection are in
 * `legacy-price-rollback.ts`.
 */
import type { PoolClient } from "pg";

type Queryable = Pick<PoolClient, "query">;

/** A priced live tenant product (`retired_at IS NULL AND default_price IS NOT NULL`). */
interface LegacyTenantPrice {
  readonly productId: string;
  readonly price: string;
  readonly currencyCode: string;
}

/** A priced live override of a live product (both `retired_at IS NULL`, `price IS NOT NULL`). */
interface LegacyOverridePrice extends LegacyTenantPrice {
  readonly storeId: string;
}

/**
 * The tenant's priced live legacy rows, ordered by product (and Store), so a plan is deterministic.
 * An override of a retired product is skipped: a product retire keeps its overrides live, but the
 * product is gone for the import (spec 044 §4.2, §4.3).
 * The import reads every Store's overrides, so it sets the tenant-wide store GUC (`'*'`) for the
 * rest of the caller's transaction, as the console catalogue detail does: `store_product_overrides`
 * otherwise shows no row when `app.current_store` is empty (0011 carve-out, fail closed).
 */
export async function readLegacyPrices(
  client: Queryable,
  tenantId: string,
): Promise<{ book: LegacyTenantPrice[]; store: LegacyOverridePrice[] }> {
  const book = await client.query<LegacyTenantPrice>(
    `SELECT id::text AS "productId", default_price::text AS price, default_currency_code AS "currencyCode"
       FROM tenant_products
      WHERE tenant_id = $1::uuid AND retired_at IS NULL AND default_price IS NOT NULL
      ORDER BY id`,
    [tenantId],
  );
  await client.query("SELECT set_config('app.current_store', '*', true)");
  const store = await client.query<LegacyOverridePrice>(
    `SELECT o.store_id::text AS "storeId", o.product_id::text AS "productId", o.price::text AS price, o.currency_code AS "currencyCode"
       FROM store_product_overrides o
       JOIN tenant_products p ON p.tenant_id = o.tenant_id AND p.id = o.product_id AND p.retired_at IS NULL
      WHERE o.tenant_id = $1::uuid AND o.retired_at IS NULL AND o.price IS NOT NULL
      ORDER BY o.product_id, o.store_id`,
    [tenantId],
  );
  return { book: book.rows, store: store.rows };
}

/**
 * RTV-124: the distinct currencies of the rows {@link readLegacyPrices} reads (the import refuses a tenant with two), at
 * most two. Sets the tenant-wide store GUC for the rest of the caller's transaction, for the same reason.
 */
export async function legacyPriceCurrencies(client: Queryable, tenantId: string): Promise<string[]> {
  await client.query("SELECT set_config('app.current_store', '*', true)");
  const r = await client.query<{ currency: string }>(
    `SELECT default_currency_code AS currency
       FROM tenant_products
      WHERE tenant_id = $1::uuid AND retired_at IS NULL AND default_price IS NOT NULL
      UNION
     SELECT o.currency_code
       FROM store_product_overrides o
       JOIN tenant_products p ON p.tenant_id = o.tenant_id AND p.id = o.product_id AND p.retired_at IS NULL
      WHERE o.tenant_id = $1::uuid AND o.retired_at IS NULL AND o.price IS NOT NULL
      LIMIT 2`,
    [tenantId],
  );
  return r.rows.map((x) => x.currency);
}

/** The import watermark (§4.3 step 2): the tenant's highest `catalog_change_log.sequence`, 0 when none. */
export async function catalogChangeLogHead(client: Queryable, tenantId: string): Promise<number> {
  const r = await client.query<{ head: string }>(
    `SELECT COALESCE(max(sequence), 0)::text AS head FROM catalog_change_log WHERE tenant_id = $1::uuid`,
    [tenantId],
  );
  return Number(r.rows[0]?.head ?? "0");
}

/** How many `price_history` rows the tenant has (§4.5: expected 0, F2). */
export async function legacyPriceHistoryCount(client: Queryable, tenantId: string): Promise<number> {
  const r = await client.query<{ n: string }>(`SELECT count(*)::text AS n FROM price_history WHERE tenant_id = $1::uuid`, [tenantId]);
  return Number(r.rows[0]?.n ?? "0");
}

/**
 * RT-1485 PR-11 core (spec 044 §5.1): the tenant's live products (`retired_at IS NULL`), priced or not,
 * ordered: the product side of the equivalence sweep set.
 */
export async function liveProductIds(client: Queryable, tenantId: string): Promise<string[]> {
  const r = await client.query<{ id: string }>(
    `SELECT id::text AS id FROM tenant_products WHERE tenant_id = $1::uuid AND retired_at IS NULL ORDER BY id`,
    [tenantId],
  );
  return r.rows.map((x) => x.id);
}

/**
 * RT-1485 PR-11 core (spec 044 §5.3 `import_lag`): the `(product, Store or null)` pairs a change-log row
 * above `sequence` names. A null Store is a tenant-wide row (it touches the product at every Store).
 *
 * With `scope` (RTV-19, the read-down shadow) only the rows that can touch one Store's listed
 * products: that Store's rows and the tenant-wide ones, for those products. The shadow runs on the
 * POS read path, so it never reads the whole tail since the watermark.
 */
export async function changeLogPairsSince(
  client: Queryable,
  tenantId: string,
  sequence: number,
  scope?: { readonly storeId: string; readonly productIds: readonly string[] },
): Promise<Array<{ readonly productId: string; readonly storeId: string | null }>> {
  const scoped = scope === undefined ? "" : ` AND (store_id = $3::uuid OR store_id IS NULL) AND product_id = ANY($4::uuid[])`;
  const params = scope === undefined ? [tenantId, sequence] : [tenantId, sequence, scope.storeId, scope.productIds];
  const r = await client.query<{ productId: string; storeId: string | null }>(
    `SELECT DISTINCT product_id::text AS "productId", store_id::text AS "storeId"
       FROM catalog_change_log WHERE tenant_id = $1::uuid AND sequence > $2::bigint${scoped}`,
    params,
  );
  return r.rows;
}
