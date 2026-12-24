/**
 * RTV-28 — the people who may decide on something in one store of a tenant, by their OWN active membership, as a public
 * port of `memberships` (RT-1453): not revoked, not deleted, the user not deleted, and the role owner, tenant_admin or
 * store_manager. Platform-admin authority (RT-1470) does not count: a platform admin is listed only as a member.
 *
 * `reachesStore` says whether that membership covers the store ('all', or a `store_access` row). A person without it is
 * still returned, because the role of the person who recorded something counts wherever they work now.
 *
 * Runs on the caller's tenant-scoped client (RLS); `tenantId` is also explicit.
 */
import type { PoolClient } from "pg";

import { usersLiveAt } from "../auth";

export interface StoreDecider {
  readonly userId: string;
  readonly roleCode: string;
  readonly reachesStore: boolean;
  /** Their membership covers every store of the tenant, also a deleted one. */
  readonly reachesAll: boolean;
}

const DECIDER_ROLES = ["owner", "tenant_admin", "store_manager"];

/** `reached` lists which of `storeIds` the membership covers. */
async function activeDeciders(client: PoolClient, tenantId: string, storeIds: readonly string[]) {
  const r = await client.query<{ userId: string; roleCode: string; reachesAll: boolean; reached: string[] }>(
    `SELECT m.user_id::text AS "userId", r.code AS "roleCode", m.store_access_kind = 'all' AS "reachesAll",
            ARRAY(SELECT s.id::text FROM unnest($3::uuid[]) AS s(id)
                   WHERE m.store_access_kind = 'all'
                      OR EXISTS (SELECT 1 FROM store_access sa WHERE sa.membership_id = m.id AND sa.store_id = s.id)
            ) AS reached
       FROM memberships m
       JOIN roles r ON r.id = m.role_id AND r.tenant_id = m.tenant_id AND r.code = ANY($2::text[])
      WHERE m.tenant_id = $1::uuid AND m.revoked_at IS NULL AND m.deleted_at IS NULL
      ORDER BY m.user_id`,
    [tenantId, DECIDER_ROLES, storeIds],
  );
  const live = await usersLiveAt(client, { userIds: r.rows.map((row) => row.userId), at: new Date().toISOString() });
  return r.rows.filter((row) => live.has(row.userId));
}

/** Every decider of the tenant, wherever they work. */
export async function tenantDeciders(
  client: PoolClient,
  tenantId: string,
): Promise<ReadonlyArray<Omit<StoreDecider, "reachesStore">>> {
  return await activeDeciders(client, tenantId, []);
}

/** Every decider of the tenant for each of `storeIds`, by store id (lower case). */
export async function storeDeciders(
  client: PoolClient,
  tenantId: string,
  storeIds: readonly string[],
): Promise<ReadonlyMap<string, readonly StoreDecider[]>> {
  const ids = storeIds.map((id) => id.toLowerCase());
  const people = ids.length === 0 ? [] : await activeDeciders(client, tenantId, ids);
  return new Map(
    ids.map((id) => [
      id,
      people.map(({ userId, roleCode, reachesAll, reached }) => ({ userId, roleCode, reachesAll, reachesStore: reached.includes(id) })),
    ]),
  );
}
