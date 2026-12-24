/**
 * Who is told about support access to a shop (RTV-58), as a public port of `context` (the reader of
 * `memberships`). Runs on the caller's client, under a platform context or the tenant's own.
 *
 * Never a staff account, nor a deleted user. Unlike the member lists elsewhere, it ignores the
 * tenant's status: a suspended shop is told about its suspension.
 */
import { and, desc, eq, inArray, isNotNull, isNull, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";

import type { SupportNoticeRecipientKind } from "@data-pulse-2/db";
import { memberships, roles, users } from "@data-pulse-2/db/schema";

export interface SupportNoticeRecipient {
  readonly userId: string;
  readonly kind: SupportNoticeRecipientKind;
}

/** The people who can answer a request: the shop's active owners. */
export async function supportRequestRecipients(
  client: PoolClient,
  tenantId: string,
): Promise<readonly SupportNoticeRecipient[]> {
  return asRecipients(await activeHolders(client, tenantId, ["owner"]), "member");
}

/**
 * The people told about an entry or a suspension: active owners and tenant admins. With none left, the
 * newest former owner and the store managers, who cannot open the support page (`fallback`).
 */
export async function supportAlertRecipients(
  client: PoolClient,
  tenantId: string,
): Promise<readonly SupportNoticeRecipient[]> {
  const members = await activeHolders(client, tenantId, ["owner", "tenant_admin"]);
  if (members.length > 0) return asRecipients(members, "member");
  const formerOwner = await holders(client, tenantId, ["owner"], isNotNull(memberships.revokedAt)).limit(1);
  const managers = await activeHolders(client, tenantId, ["store_manager"]);
  return asRecipients([...formerOwner.map((row) => row.userId), ...managers], "fallback");
}

async function activeHolders(client: PoolClient, tenantId: string, codes: readonly string[]): Promise<string[]> {
  return (await holders(client, tenantId, codes, isNull(memberships.revokedAt))).map((row) => row.userId);
}

function holders(client: PoolClient, tenantId: string, codes: readonly string[], membership: SQL) {
  return drizzle(client)
    .select({ userId: memberships.userId })
    .from(memberships)
    .innerJoin(roles, eq(roles.id, memberships.roleId))
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.tenantId, tenantId),
        inArray(roles.code, [...codes]),
        membership,
        isNull(memberships.deletedAt),
        isNull(users.deletedAt),
        eq(users.isPlatformAdmin, false),
      ),
    )
    .orderBy(desc(memberships.revokedAt), memberships.userId);
}

function asRecipients(userIds: readonly string[], kind: SupportNoticeRecipientKind): SupportNoticeRecipient[] {
  return [...new Set(userIds)].map((userId) => ({ userId, kind }));
}
