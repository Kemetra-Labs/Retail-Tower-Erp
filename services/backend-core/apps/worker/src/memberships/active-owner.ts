/**
 * RTV-58 — whether a user is an active owner of a tenant now, owned by `memberships` (module-map.json:
 * `memberships`, `roles`). Runs on the CALLER's client, so its transaction and tenant context apply.
 */
import type { PoolClient } from "pg";

export async function isActiveOwner(client: Pick<PoolClient, "query">, tenantId: string, userId: string): Promise<boolean> {
  const { rowCount } = await client.query(
    `SELECT 1 FROM memberships m JOIN roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id
      WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.revoked_at IS NULL AND m.deleted_at IS NULL AND r.code = 'owner'`,
    [tenantId, userId],
  );
  return (rowCount ?? 0) > 0;
}
