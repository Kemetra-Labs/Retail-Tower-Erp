/**
 * RT-1551 — the worker's reads of not-deleted tenant ids, owned by `tenants` (module-map.json), for the sweeps that
 * walk tenants one at a time (the sale re-drive, RT-457; the stock-run sweep, RT-179).
 *
 * Runs on the CALLER's client: the caller keeps its own platform-admin context (`runWithTenantContext`), so the
 * RT-1389 platform-admin ratchet (system-privilege-fences.spec.ts) still sees each sweep's site.
 */
import type { PoolClient } from "pg";

/** Every tenant that is not deleted, whatever its status, by id. */
export async function listLiveTenantIds(client: Pick<PoolClient, "query">): Promise<string[]> {
  const r = await client.query<{ id: string }>(`SELECT id FROM tenants WHERE deleted_at IS NULL ORDER BY id`);
  return r.rows.map((row) => row.id);
}

/** Every active tenant that is not deleted, by id. */
export async function listActiveTenantIds(client: Pick<PoolClient, "query">): Promise<string[]> {
  const r = await client.query<{ id: string }>(
    `SELECT id FROM tenants
            WHERE deleted_at IS NULL AND status = 'active'
            ORDER BY id`,
  );
  return r.rows.map((row) => row.id);
}
