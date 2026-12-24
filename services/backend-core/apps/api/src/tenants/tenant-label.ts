/**
 * RTV-62: a tenant's name and status, so an operator command can show which shop it is about to change. Read on the
 * caller's client (tenant RLS in force).
 */
import type { PoolClient } from "pg";

/** Null when the tenant is deleted, unknown or not visible. */
export async function tenantNameAndStatus(
  client: Pick<PoolClient, "query">,
  tenantId: string,
): Promise<{ readonly name: string; readonly status: string } | null> {
  const r = await client.query<{ name: string; status: string }>(
    `SELECT name, status FROM tenants WHERE id = $1::uuid AND deleted_at IS NULL`,
    [tenantId],
  );
  return r.rows[0] ?? null;
}
