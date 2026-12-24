/**
 * RTV-83 — the time zones of a scope's active stores, owned by `stores` (module-map.json). Runs on the
 * CALLER's client, under that tenant's own context.
 */
import type { PoolClient } from "pg";

/** One zone per active, not deleted store of `storeIds` (null: every one), by zone name. */
export async function activeStoreZones(
  client: Pick<PoolClient, "query">,
  tenantId: string,
  storeIds: readonly string[] | null,
): Promise<string[]> {
  const r = await client.query<{ timezone: string }>(
    `SELECT timezone FROM stores
      WHERE tenant_id = $1 AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[])) AND deleted_at IS NULL AND is_active
      ORDER BY timezone`,
    [tenantId, storeIds],
  );
  return r.rows.map((row) => row.timezone);
}
