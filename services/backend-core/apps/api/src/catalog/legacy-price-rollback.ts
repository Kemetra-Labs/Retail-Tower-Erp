/**
 * RTV-21 — the legacy price rows as the Pricing rollback R1 (spec 044 §8.2) needs them: the row locks
 * it takes before it reads, and the one privileged write, `pricing_reverse_project` (0132). Catalog owns
 * these tables, so Pricing asks here instead of naming them.
 */
import type { PoolClient } from "pg";

type Queryable = Pick<PoolClient, "query">;

/**
 * Locks every product row of the tenant, retired or not, in id order. `NO KEY`: a price writer waits,
 * while stock, receipt and offer rows that only reference a product go on (RT-1337).
 */
export async function lockLegacyProducts(client: Queryable, tenantId: string): Promise<number> {
  const r = await client.query(`SELECT id FROM tenant_products WHERE tenant_id = $1::uuid ORDER BY id FOR NO KEY UPDATE`, [tenantId]);
  return r.rowCount ?? 0;
}

/**
 * Locks the override rows of each Store, in `(store, id)` order. A row lock needs the UPDATE policy,
 * which `app.current_store = '*'` does not pass: it would lock nothing and say so to no one. So each
 * Store is pinned in turn and the locked count is checked against the rows that Store reads.
 */
export async function lockLegacyOverrides(client: Queryable, tenantId: string, storeIds: readonly string[]): Promise<number> {
  let locked = 0;
  for (const storeId of [...storeIds].sort()) {
    await client.query("SELECT set_config('app.current_store', $1, true)", [storeId]);
    const seen = await client.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM store_product_overrides WHERE tenant_id = $1::uuid AND store_id = $2::uuid`,
      [tenantId, storeId],
    );
    const rows = await client.query(
      `SELECT id FROM store_product_overrides WHERE tenant_id = $1::uuid AND store_id = $2::uuid ORDER BY id FOR NO KEY UPDATE`,
      [tenantId, storeId],
    );
    if (rows.rowCount !== Number(seen.rows[0]?.n)) {
      throw new Error(`legacy rollback: ${rows.rowCount ?? 0} of ${seen.rows[0]?.n} override rows of store ${storeId} could be locked`);
    }
    locked += rows.rowCount ?? 0;
  }
  await client.query("SELECT set_config('app.current_store', '', true)");
  return locked;
}

/** One legacy price write of the rollback: the product's default price (`storeId` null) or one Store's override. */
export interface ReverseProjection {
  readonly tenantId: string;
  readonly productId: string;
  readonly storeId: string | null;
  /** Null clears the price (a price-only override row is retired). */
  readonly price: string | null;
  readonly currencyCode: string;
  readonly actorUserId: string;
  readonly correlationId: string;
}

/** `pricing_reverse_project`: the only write the freeze lets through, for a member of its owner role. */
export async function reverseProjectPrice(client: Queryable, w: ReverseProjection): Promise<void> {
  await client.query(`SELECT pricing_reverse_project($1, $2, $3, $4::numeric, $5::char(3), $6, $7)`, [
    w.tenantId,
    w.productId,
    w.storeId,
    w.price,
    w.price === null ? null : w.currencyCode,
    w.actorUserId,
    w.correlationId,
  ]);
}
