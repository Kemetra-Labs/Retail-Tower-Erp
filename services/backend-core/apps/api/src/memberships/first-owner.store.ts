/**
 * Owner invitations by staff (RTV-58, migration 0174): the SQL, for a shop's first owner and a lost one. Plain functions over one
 * `PoolClient` in a platform context. Everything that changes or accepts one locks the tenant
 * first, then the invitation.
 */
import { memberships, tenants, users } from "@data-pulse-2/db/schema";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";

export type OwnerInvitationKind = "first_owner" | "lost_owner";
export type FirstOwnerRefusal = "tenant_not_active" | "shop_has_members";

export interface FirstOwnerInvitation {
  readonly id: string;
  readonly email: string;
  readonly status: "pending" | "accepted" | "expired" | "revoked";
  readonly created_at: Date;
  readonly expires_at: Date;
}

/** What this role can do with the table (its grant script is run by hand). */
export async function firstOwnerTable(
  client: PoolClient,
): Promise<{ readonly readable: boolean; readonly usable: boolean }> {
  const { rows } = await client.query<{ readable: boolean; usable: boolean }>(
    `SELECT COALESCE(has_table_privilege(t.oid, 'SELECT'), false) AS readable,
            COALESCE(has_table_privilege(t.oid, 'SELECT') AND has_table_privilege(t.oid, 'INSERT'), false) AS usable
       FROM (SELECT to_regclass('public.support_owner_invitations')::oid AS oid) t`,
  );
  return rows[0] ?? { readable: false, usable: false };
}

/**
 * The tenant's status, or null when it is missing or deleted. `update` holds it against a
 * suspension and against any new membership, whose foreign key needs the tenant row; `no key update`
 * against a suspension only.
 */
export async function tenantStatus(client: PoolClient, tenantId: string, lock: "update" | "no key update" | "none"): Promise<string | null> {
  const query = drizzle(client)
    .select({ status: tenants.status })
    .from(tenants)
    .where(and(eq(tenants.id, tenantId), isNull(tenants.deletedAt)));
  const rows = await (lock === "none" ? query : query.for(lock));
  return rows[0]?.status ?? null;
}

/** Why a first owner cannot join now, or null. Any membership counts, revoked, deleted and staff ones too. */
export async function firstOwnerRefusal(
  client: PoolClient,
  tenantId: string,
  status: string,
): Promise<FirstOwnerRefusal | null> {
  if (status !== "active") return "tenant_not_active";
  const { rowCount } = await client.query(`SELECT 1 FROM memberships WHERE tenant_id = $1 LIMIT 1`, [tenantId]);
  return rowCount === 0 ? null : "shop_has_members";
}

/** Null for an ordinary invitation. */
export async function ownerInvitationKind(client: PoolClient, invitationId: string): Promise<OwnerInvitationKind | null> {
  const { rows } = await client.query<{ kind: OwnerInvitationKind }>(
    `SELECT kind FROM support_owner_invitations WHERE invitation_id = $1`,
    [invitationId],
  );
  return rows[0]?.kind ?? null;
}

/** The tenant's newest first-owner invitation, in any state. */
export async function latestFirstOwnerInvitation(
  client: PoolClient,
  tenantId: string,
): Promise<FirstOwnerInvitation | null> {
  const { rows } = await client.query<FirstOwnerInvitation>(
    `SELECT i.id, i.email::text AS email, i.created_at, i.expires_at,
            CASE WHEN i.status = 'pending' AND i.expires_at <= now() THEN 'expired' ELSE i.status END AS status
       FROM support_owner_invitations s
       JOIN invitations i ON i.id = s.invitation_id
      WHERE s.tenant_id = $1 AND s.kind = 'first_owner'
      ORDER BY s.created_at DESC, s.invitation_id DESC
      LIMIT 1`,
    [tenantId],
  );
  return rows[0] ?? null;
}

/** Revokes the tenant's unused invitations of this kind; returns the ids of those still usable until now. */
export async function revokeOwnerInvitations(client: PoolClient, tenantId: string, kind: OwnerInvitationKind): Promise<string[]> {
  const { rows } = await client.query<{ id: string; usable: boolean }>(
    `UPDATE invitations i
        SET status = CASE WHEN i.expires_at > now() THEN 'revoked' ELSE 'expired' END, updated_at = now()
       FROM support_owner_invitations s
      WHERE s.invitation_id = i.id AND s.tenant_id = $1 AND i.tenant_id = $1 AND s.kind = $2 AND i.status = 'pending'
      RETURNING i.id, i.expires_at > now() AS usable`,
    [tenantId, kind],
  );
  return rows.filter((row) => row.usable).map((row) => row.id);
}

export async function markOwnerInvitation(
  client: PoolClient,
  row: { readonly invitationId: string; readonly tenantId: string; readonly staffUserId: string; readonly kind: OwnerInvitationKind },
): Promise<void> {
  await client.query(
    `INSERT INTO support_owner_invitations (invitation_id, tenant_id, kind, created_by_user_id)
     VALUES ($1, $2, $4, $3)`,
    [row.invitationId, row.tenantId, row.staffUserId, row.kind],
  );
}

/** Whether a live account with this address is a staff account. */
export async function isStaffAddress(client: PoolClient, email: string): Promise<boolean> {
  const rows = await drizzle(client)
    .select({ staff: users.isPlatformAdmin })
    .from(users)
    .where(and(eq(users.email, email), isNull(users.deletedAt)))
    .limit(1);
  return rows[0]?.staff === true;
}

/** Whether the account with this address has, or ever had, a membership of this tenant. */
export async function wasMember(client: PoolClient, tenantId: string, email: string): Promise<boolean> {
  const rows = await drizzle(client)
    .select({ id: memberships.id })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.tenantId, tenantId), eq(users.email, email)))
    .limit(1);
  return rows.length > 0;
}

export interface NamedOwner {
  readonly user_id: string;
  readonly name: string | null;
  readonly email: string;
}

export async function ownersToName(client: PoolClient, userIds: readonly string[]): Promise<NamedOwner[]> {
  if (userIds.length === 0) return [];
  return drizzle(client)
    .select({ user_id: users.id, name: users.displayName, email: users.email })
    .from(users)
    .where(inArray(users.id, [...userIds]))
    .orderBy(users.email);
}
