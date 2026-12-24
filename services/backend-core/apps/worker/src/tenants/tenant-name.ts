/**
 * RTV-58 — the worker's read of a tenant's name, owned by `tenants` (module-map.json), whatever its
 * status. Runs on the CALLER's client, under that tenant's own context.
 */
import type { PoolClient } from "pg";

export async function tenantName(client: Pick<PoolClient, "query">, tenantId: string): Promise<string> {
  const { rows } = await client.query<{ name: string }>(`SELECT name FROM tenants WHERE id = $1`, [tenantId]);
  if (rows[0] === undefined) throw new Error("tenantName: the tenant is not visible in this context");
  return rows[0].name;
}
