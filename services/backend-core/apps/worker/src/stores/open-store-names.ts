/**
 * RTV-153 — the worker's read of stores that are trading (active, not deleted), owned by `stores` (module-map.json).
 * Runs on the CALLER's client, under that tenant's own context.
 */
import type { PoolClient } from "pg";

/** The name of each of `storeIds` that is the tenant's, active and not deleted. */
export async function openStoreNames(
  client: Pick<PoolClient, "query">,
  tenantId: string,
  storeIds: readonly string[],
): Promise<Map<string, string>> {
  if (storeIds.length === 0) return new Map();
  const r = await client.query<{ id: string; name: string }>(
    `SELECT id, name FROM stores WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL AND is_active`,
    [tenantId, storeIds],
  );
  return new Map(r.rows.map((row) => [row.id, row.name]));
}
