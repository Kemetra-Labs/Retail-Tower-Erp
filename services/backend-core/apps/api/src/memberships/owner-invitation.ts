/** What staff inviting a shop's first owner and restoring a lost one have in common (RTV-58). */
import { generateRawToken, hashToken } from "@data-pulse-2/auth";
import { runWithTenantContext } from "@data-pulse-2/db";
import { newId } from "@data-pulse-2/shared";
import { ConflictException, ForbiddenException, NotFoundException, UnauthorizedException } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";

import type { Principal } from "../auth";
import type { MembershipRepository } from "../context";
import { isStaffAddress, markOwnerInvitation, tenantStatus, type OwnerInvitationKind } from "./first-owner.store";
import type { InvitationsRepository } from "./invitations.repository";
import { INVITATION_TTL_MS, platformTenantCtx } from "./invitations.service";

export async function requireStaff(memberships: MembershipRepository, principal: Principal | undefined): Promise<string> {
  if (principal?.kind !== "session") throw new UnauthorizedException("Unauthorized");
  if (!(await memberships.isPlatformAdmin(principal.userId))) {
    throw new ForbiddenException({ code: "forbidden", message: "Platform admin required" });
  }
  return principal.userId;
}

/** Staff's transaction in one tenant; `requireReady` refuses while a table is missing. */
export function inTenantAsStaff<T>(
  pool: Pool,
  tenantId: string,
  requireReady: (client: PoolClient) => Promise<void>,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return runWithTenantContext(pool, platformTenantCtx(tenantId), async (client) => {
    await requireReady(client);
    return work(client);
  });
}

/** The status of a tenant that exists, locked. */
export async function lockTenant(client: PoolClient, tenantId: string, lock: "update" | "no key update"): Promise<string> {
  const status = await tenantStatus(client, tenantId, lock);
  if (status === null) throw new NotFoundException("Not Found");
  return status;
}

export async function requireNotStaffAddress(client: PoolClient, email: string): Promise<void> {
  if (await isStaffAddress(client, email)) {
    throw conflict("staff_account_not_allowed", "This address belongs to a staff account; use the owner's own address");
  }
}

/**
 * An owner invitation to all stores, marked as `kind`. The caller locked the tenant, and first revoked
 * the ones it replaces. The token goes out by email after the commit.
 */
export async function createOwnerInvitation(
  client: PoolClient,
  invitations: InvitationsRepository,
  input: { readonly tenantId: string; readonly email: string; readonly staffUserId: string; readonly kind: OwnerInvitationKind },
): Promise<{ readonly invitationId: string; readonly rawToken: string }> {
  const { tenantId, email, staffUserId, kind } = input;
  const roleId = await invitations.findRoleId(client, tenantId, "owner");
  if (roleId === null) throw conflict("owner_role_missing", "This tenant has no owner role yet");
  await invitations.autoExpireStale(client, tenantId, email);
  if (await invitations.findPendingByEmail(client, tenantId, email)) {
    throw conflict("invitation_already_pending", "An ordinary invitation to this address is already waiting");
  }
  const invitationId = newId();
  const rawToken = generateRawToken();
  await invitations.create(client, {
    id: invitationId,
    tenantId,
    email,
    roleId,
    storeAccessKind: "all",
    invitedStoreIds: [],
    invitedByUserId: staffUserId,
    tokenHash: hashToken(rawToken),
    expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
  });
  await markOwnerInvitation(client, { invitationId, tenantId, staffUserId, kind });
  return { invitationId, rawToken };
}

export function conflict(code: string, message: string): ConflictException {
  return new ConflictException({ code, message });
}
