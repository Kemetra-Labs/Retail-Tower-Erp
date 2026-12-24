/**
 * RTV-83 — which stores a member's morning summary may cover, owned by `memberships` (module-map.json:
 * `memberships`, `roles`, `store_access`). The rule of `storeAlertRecipientUserIds`, read the other way
 * round: a live membership as owner or tenant admin, or as store manager. Runs on the CALLER's client.
 */
import type { PoolClient } from "pg";

const SQL = `
  SELECT m.store_access_kind AS kind,
         ARRAY(SELECT sa.store_id::text FROM store_access sa
                WHERE sa.tenant_id = m.tenant_id AND sa.membership_id = m.id) AS store_ids
    FROM memberships m
    JOIN roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id
   WHERE m.tenant_id = $1 AND m.user_id = $2
     AND m.revoked_at IS NULL AND m.deleted_at IS NULL
     AND r.code IN ('owner', 'tenant_admin', 'store_manager')`;

/**
 * `storeIds` null: every store of the tenant. The whole result null: this person receives nothing.
 * A grant kind that is neither `all` nor `specific` covers no store.
 */
export async function briefingStoreScope(
  client: Pick<PoolClient, "query">,
  tenantId: string,
  userId: string,
): Promise<{ readonly storeIds: readonly string[] | null } | null> {
  const r = await client.query<{ kind: string | null; store_ids: string[] }>(SQL, [tenantId, userId]);
  const row = r.rows[0];
  if (row === undefined) return null;
  if (row.kind === "all") return { storeIds: null };
  return { storeIds: row.kind === "specific" ? row.store_ids : [] };
}
