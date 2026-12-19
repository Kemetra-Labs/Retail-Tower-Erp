/**
 * Tenant-scoped role and store lookups shared by `MembershipsRepository` and
 * `InvitationsRepository`. Both validate a requested role code and store list
 * against the caller's tenant with the same queries; one copy keeps the two
 * write paths (membership update, invitation create) from drifting apart.
 */
import { roles, stores } from "@data-pulse-2/db/schema";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { PoolClient } from "pg";

/**
 * Look up a role by `code` within `tenantId`. Returns `null` when the code
 * doesn't exist in this tenant. `platform_admin` is a platform-level role
 * (tenantId IS NULL in the DB) — callers must reject it before calling.
 */
export async function findTenantRoleId(
  client: PoolClient,
  tenantId: string,
  code: string,
): Promise<string | null> {
  const rows = await drizzle(client)
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.tenantId, tenantId), eq(roles.code, code)))
    .limit(1);
  return rows[0]?.id ?? null;
}

/**
 * Returns the subset of `ids` that do NOT belong to `tenantId` or are
 * soft-deleted (empty = all valid).
 */
export async function findInvalidTenantStoreIds(
  client: PoolClient,
  tenantId: string,
  ids: string[],
): Promise<string[]> {
  if (ids.length === 0) return [];
  const validRows = await drizzle(client)
    .select({ id: stores.id })
    .from(stores)
    .where(
      and(
        eq(stores.tenantId, tenantId),
        inArray(stores.id, ids),
        isNull(stores.deletedAt),
      ),
    );
  const validSet = new Set(validRows.map((r) => r.id));
  return ids.filter((id) => !validSet.has(id));
}
