/**
 * `first-owner-invitation.openapi.yaml` (RTV-58): platform staff invite the first owner of a
 * shop that never had a member. Without migration 0181 or its hand-run grants: 503.
 */
import { Inject, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";

import { insertAuditRowInTransaction } from "../audit";
import type { Principal } from "../auth";
import { MembershipRepository } from "../context";
import { PG_POOL } from "../database";
import { EMAIL_JOB_ENQUEUER, type EmailJobEnqueuer } from "../email";
import { StaffCaller } from "../platform-support-sessions";
import {
  firstOwnerRefusal,
  firstOwnerTable,
  latestFirstOwnerInvitation,
  revokeOwnerInvitations,
  tenantStatus,
  type FirstOwnerInvitation,
  type FirstOwnerRefusal,
} from "./first-owner.store";
import { InvitationsRepository } from "./invitations.repository";
import { conflict, createOwnerInvitation, inTenantAsStaff, lockTenant, requireNotStaffAddress } from "./owner-invitation";

export interface FirstOwnerState {
  readonly tenant_id: string;
  readonly allowed: boolean;
  readonly reason: FirstOwnerRefusal | null;
  readonly invitation: FirstOwnerInvitation | null;
}

const REFUSALS: Readonly<Record<FirstOwnerRefusal, string>> = {
  tenant_not_active: "The tenant is not active",
  shop_has_members: "This shop has, or had, a member; its owner invites the others",
};

@Injectable()
export class FirstOwnerInvitationService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly memberships: MembershipRepository,
    private readonly invitations: InvitationsRepository,
    @Inject(EMAIL_JOB_ENQUEUER) private readonly email: EmailJobEnqueuer,
  ) {}

  async read(principal: Principal | undefined, tenantId: string): Promise<FirstOwnerState> {
    const staff = await StaffCaller.check(this.memberships, principal);
    return inTenantAsStaff(this.pool, staff, tenantId, requireReadable, async (client) => {
      const status = await tenantStatus(client, tenantId, "none");
      if (status === null) throw new NotFoundException("Not Found");
      return state(client, tenantId, status);
    });
  }

  async create(
    principal: Principal | undefined,
    tenantId: string,
    email: string,
    requestId: string | null,
  ): Promise<FirstOwnerState> {
    const staff = await StaffCaller.check(this.memberships, principal);
    const { rawToken, result } = await inTenantAsStaff(this.pool, staff, tenantId, requireUsable, async (client) => {
      const status = await lockTenant(client, tenantId, "update");
      const refusal = await firstOwnerRefusal(client, tenantId, status);
      if (refusal !== null) throw conflict(refusal, REFUSALS[refusal]);
      await requireNotStaffAddress(client, email);
      const replaced = await revokeOwnerInvitations(client, tenantId, "first_owner");
      const { invitationId, rawToken } = await createOwnerInvitation(client, this.invitations, {
        tenantId,
        email,
        staffUserId: staff.userId,
        kind: "first_owner",
      });
      await audit(client, "platform.first_owner.invited", { tenantId, staffUserId: staff.userId, invitationId, requestId, replaced: replaced.length > 0 });
      return { rawToken, result: await state(client, tenantId, status) };
    });
    // After the commit, as for an ordinary invitation. A lost job is repaired by sending again.
    await this.email.enqueueInvitation({ email, rawToken, tenantId });
    return result;
  }

  async cancel(principal: Principal | undefined, tenantId: string, requestId: string | null): Promise<FirstOwnerState> {
    const staff = await StaffCaller.check(this.memberships, principal);
    return inTenantAsStaff(this.pool, staff, tenantId, requireReadable, async (client) => {
      const status = await lockTenant(client, tenantId, "update");
      const revoked = await revokeOwnerInvitations(client, tenantId, "first_owner");
      for (const invitationId of revoked) {
        await audit(client, "platform.first_owner.cancelled", { tenantId, staffUserId: staff.userId, invitationId, requestId, replaced: false });
      }
      const after = await state(client, tenantId, status);
      if (after.invitation?.status === "accepted") {
        throw conflict("invitation_accepted", "The invitation was already accepted");
      }
      return after;
    });
  }
}

/** Enough to see and cancel one, which must work while inviting is paused. */
async function requireReadable(client: PoolClient): Promise<void> {
  if (!(await firstOwnerTable(client)).readable) throw unavailable();
}

async function requireUsable(client: PoolClient): Promise<void> {
  if (!(await firstOwnerTable(client)).usable) throw unavailable();
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: "first_owner_unavailable",
    message: "Inviting a first owner is not available on this server",
  });
}

async function state(client: PoolClient, tenantId: string, status: string): Promise<FirstOwnerState> {
  const reason = await firstOwnerRefusal(client, tenantId, status);
  return {
    tenant_id: tenantId,
    allowed: reason === null,
    reason,
    invitation: await latestFirstOwnerInvitation(client, tenantId),
  };
}

function audit(
  client: PoolClient,
  action: string,
  row: {
    readonly tenantId: string;
    readonly staffUserId: string;
    readonly invitationId: string;
    readonly requestId: string | null;
    readonly replaced: boolean;
  },
): Promise<void> {
  return insertAuditRowInTransaction(client, {
    tenantId: row.tenantId,
    actorUserId: row.staffUserId,
    storeId: null,
    action,
    targetType: "invitation",
    targetId: row.invitationId,
    requestId: row.requestId,
    metadata: { replaced: row.replaced },
  });
}
