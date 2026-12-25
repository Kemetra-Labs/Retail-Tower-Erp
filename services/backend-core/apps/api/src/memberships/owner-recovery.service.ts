/**
 * Staff's side of `owner-recovery.openapi.yaml` (RTV-58): restoring a shop's owner who lost access.
 *
 * Start tells everyone concerned; after the wait, complete invites the new owner. Both lock the tenant,
 * then the recovery, and look again whether the recovery may go on (`endReasonNow`): what complete
 * finds is committed before the refusal is thrown. List and cancel lock the recovery only, and work
 * while starting is paused. Accepting is checked in `FirstOwnerAcceptGate`.
 */
import { ConflictException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";

import { SessionRepository, type Principal } from "../auth";
import { MembershipRepository, supportAlertRecipients, supportRequestRecipients } from "../context";
import { PG_POOL } from "../database";
import { EMAIL_JOB_ENQUEUER, type EmailJobEnqueuer } from "../email";
import {
  completeOwnerRecovery,
  endOwnerRecovery,
  endReasonNow,
  hasShownName,
  isClosed,
  listOwnerRecoveries,
  lockOwnerRecovery,
  recoveryClosed,
  recoveryUnavailable,
  requireOwnerRecovery,
  staffActor,
  StaffCaller,
  staffRecoveryBodies,
  startOwnerRecovery,
  SupportNoticeLiveness,
  type KeyReader,
  type OwnerRecoveryBody,
  type OwnerRecoveryRecord,
} from "../platform-support-sessions";
import { REDIS_CLIENT } from "../redis";
import { firstOwnerTable, ownersToName, revokeOwnerInvitations, tenantStatus, wasMember, type NamedOwner } from "./first-owner.store";
import { InvitationsRepository } from "./invitations.repository";
import { conflict, createOwnerInvitation, inTenantAsStaff, lockTenant, requireNotStaffAddress } from "./owner-invitation";
import type { StartOwnerRecoveryInput } from "./owner-recovery.dto";

@Injectable()
export class OwnerRecoveryService {
  private readonly notices: SupportNoticeLiveness;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly memberships: MembershipRepository,
    private readonly invitations: InvitationsRepository,
    private readonly sessions: SessionRepository,
    @Inject(EMAIL_JOB_ENQUEUER) private readonly email: EmailJobEnqueuer,
    @Inject(REDIS_CLIENT) redis: KeyReader,
  ) {
    this.notices = new SupportNoticeLiveness(redis);
  }

  async list(
    principal: Principal | undefined,
    tenantId: string,
    requestId: string | null,
  ): Promise<{ readonly items: readonly OwnerRecoveryBody[]; readonly owners: readonly NamedOwner[] }> {
    const staff = await StaffCaller.check(this.memberships, principal);
    return inTenantAsStaff(this.pool, staff, tenantId, requireEndable, async (client) => {
      // Before the status, so that a recovery started after a reactivation is not read as suspended.
      const open = await lockOwnerRecovery(client, tenantId, "open");
      const status = await tenantStatus(client, tenantId, "none");
      if (status === null) throw new NotFoundException("Not Found");
      if (open !== null) await this.endIfOver(client, open, status, staff.userId, requestId);
      const owners = (await supportRequestRecipients(client, tenantId)).map((person) => person.userId);
      return {
        items: await staffRecoveryBodies(client, await listOwnerRecoveries(client, tenantId)),
        owners: await ownersToName(client, owners),
      };
    });
  }

  async start(
    principal: Principal | undefined,
    tenantId: string,
    input: StartOwnerRecoveryInput,
    requestId: string | null,
  ): Promise<OwnerRecoveryBody> {
    const staff = await StaffCaller.check(this.memberships, principal);
    // Before the transaction: Redis must not hold a database connection.
    if (!(await this.notices.isAlive())) {
      throw new ServiceUnavailableException({
        code: "support_notices_unavailable",
        message: "Notices are not being sent at the moment, so nothing was started",
      });
    }
    return inTenantAsStaff(this.pool, staff, tenantId, requireReady, async (client) => {
      const status = await lockTenant(client, tenantId, "no key update");
      if (status !== "active") throw conflict("tenant_not_active", "The tenant is not active");
      if (!(await hasShownName(client, staff.userId))) {
        throw conflict("staff_name_required", "Set a display name on your account first");
      }
      const open = await lockOwnerRecovery(client, tenantId, "open");
      if (open !== null && !(await this.endIfOver(client, open, status, staff.userId, requestId))) {
        throw conflict("owner_recovery_already_open", "This shop already has an open recovery");
      }
      const ownerIds = (await supportRequestRecipients(client, tenantId)).map((person) => person.userId);
      if (!ownerIds.includes(input.lost_owner_user_id)) throw lostOwnerNotActive();
      // Their visits in the next minutes might not be recorded, so they could not stop it.
      if (await this.sessions.anyUsedSince(ownerIds, new Date())) {
        throw conflict("owner_recently_active", "An owner of this shop used the Console in the last few minutes");
      }
      await requireUsableAddress(client, tenantId, input.new_owner_email);
      const started = await startOwnerRecovery(
        client,
        {
          tenantId,
          staffUserId: staff.userId,
          lostOwnerUserId: input.lost_owner_user_id,
          newOwnerEmail: input.new_owner_email,
          reason: input.reason,
          ticketRef: input.ticket_ref ?? null,
          proof: input.proof,
          ownerIds,
          recipients: await supportAlertRecipients(client, tenantId),
        },
        requestId,
      ).catch((err: unknown) => {
        // The owner left between our check and the insert.
        throw err instanceof Error && err.message.includes("the lost owner is not an active owner") ? lostOwnerNotActive() : err;
      });
      return staffBody(client, started);
    });
  }

  async complete(
    principal: Principal | undefined,
    tenantId: string,
    id: string,
    requestId: string | null,
  ): Promise<OwnerRecoveryBody> {
    const staff = await StaffCaller.check(this.memberships, principal);
    const done = await inTenantAsStaff(this.pool, staff, tenantId, requireReady, async (client) => {
      const status = await lockTenant(client, tenantId, "no key update");
      const recovery = await lockOpen(client, tenantId, id);
      // Returned, not thrown: the ending is committed.
      if (await this.endIfOver(client, recovery, status, staff.userId, requestId)) return null;
      const email = recovery.new_owner_email;
      if (recovery.status === "waiting" || email === null) {
        throw conflict("owner_recovery_not_ready", "The wait is not over yet");
      }
      await requireUsableAddress(client, tenantId, email);
      await revokeOwnerInvitations(client, tenantId, "lost_owner");
      const { invitationId, rawToken } = await createOwnerInvitation(client, this.invitations, {
        tenantId,
        email,
        staffUserId: staff.userId,
        kind: "lost_owner",
      });
      const completed = await completeOwnerRecovery(client, recovery, { staffUserId: staff.userId, invitationId, requestId });
      return { email, rawToken, body: await staffBody(client, completed) };
    });
    if (done === null) throw recoveryClosed();
    // After the commit, as for an ordinary invitation. A lost job is repaired by sending again.
    await this.email.enqueueInvitation({ email: done.email, rawToken: done.rawToken, tenantId });
    return done.body;
  }

  async cancel(
    principal: Principal | undefined,
    tenantId: string,
    id: string,
    requestId: string | null,
  ): Promise<OwnerRecoveryBody> {
    const staff = await StaffCaller.check(this.memberships, principal);
    return inTenantAsStaff(this.pool, staff, tenantId, requireEndable, async (client) => {
      const recovery = await lockOpen(client, tenantId, id);
      if (recovery.lapsed) throw recoveryClosed();
      return staffBody(client, await endOwnerRecovery(client, recovery, "cancelled_by_staff", staffActor(staff.userId, requestId)));
    });
  }

  /** End a recovery that may not go on. The staff member who found out is the audit row's actor. */
  private async endIfOver(
    client: PoolClient,
    recovery: OwnerRecoveryRecord,
    status: string,
    staffUserId: string,
    requestId: string | null,
  ): Promise<boolean> {
    const reason = await endReasonNow(client, recovery, status, (users, since) => this.sessions.anyUsedSince(users, since));
    if (reason === null) return false;
    await endOwnerRecovery(client, recovery, reason, staffActor(staffUserId, requestId));
    return true;
  }
}

function requireEndable(client: PoolClient): Promise<void> {
  return requireOwnerRecovery(client, "endable");
}

async function requireReady(client: PoolClient): Promise<void> {
  await requireOwnerRecovery(client, "usable");
  if (!(await firstOwnerTable(client)).usable) throw recoveryUnavailable();
}

async function lockOpen(client: PoolClient, tenantId: string, id: string): Promise<OwnerRecoveryRecord> {
  const recovery = await lockOwnerRecovery(client, tenantId, { id });
  if (recovery === null) throw new NotFoundException("Not Found");
  if (isClosed(recovery)) throw recoveryClosed();
  return recovery;
}

async function requireUsableAddress(client: PoolClient, tenantId: string, email: string): Promise<void> {
  await requireNotStaffAddress(client, email);
  if (await wasMember(client, tenantId, email)) {
    throw conflict("address_was_member", "This address is or was a member of this shop; use another one");
  }
}

async function staffBody(client: PoolClient, recovery: OwnerRecoveryRecord): Promise<OwnerRecoveryBody> {
  return (await staffRecoveryBodies(client, [recovery]))[0]!;
}

function lostOwnerNotActive(): ConflictException {
  return conflict("lost_owner_not_active", "This person is not an active owner of the shop");
}
