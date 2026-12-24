/**
 * RTV-58: accepting an owner invitation that staff sent, to a shop's first owner or in place of a lost
 * one. It is checked again at that moment: the shop may have got an owner another way, or stopped it.
 */
import type { InvitationRow } from "@data-pulse-2/db/schema";
import { Injectable } from "@nestjs/common";
import type { PoolClient } from "pg";

import { SessionRepository } from "../auth";
import { createApiLogger } from "../common/api-logger";
import {
  acceptOwnerRecovery,
  endOwnerRecovery,
  endReasonNow,
  isClosed,
  lockOwnerRecovery,
  ownerRecoveryTable,
  type OwnerRecoveryRecord,
} from "../platform-support-sessions";
import {
  firstOwnerRefusal,
  firstOwnerTable,
  isStaffAddress,
  ownerInvitationKind,
  tenantStatus,
  wasMember,
  type OwnerInvitationKind,
} from "./first-owner.store";

@Injectable()
export class FirstOwnerAcceptGate {
  private readonly logger = createApiLogger("first-owner");

  constructor(private readonly sessions: SessionRepository) {}

  /**
   * True when `invitation` is one of those and may no longer be used. Call it first in the
   * platform-context transaction that accepts: it locks the tenant, and a recovery, until that
   * transaction ends. It writes nothing. An ordinary invitation is never refused here. Without
   * permission to read the table every invitation counts as ordinary: the grant script has not been run
   * yet, so none was marked.
   */
  async refuses(client: PoolClient, invitation: InvitationRow): Promise<boolean> {
    const kind = await kindOf(client, invitation);
    if (kind === null) return false;
    const refusal =
      (kind === "first_owner" ? await firstOwnerStands(client, invitation) : await this.recoveryStands(client, invitation)) ??
      ((await isStaffAddress(client, invitation.email)) ? "staff_account_not_allowed" : null);
    if (refusal === null) return false;
    this.logger.warn({ invitationId: invitation.id, kind, reason: refusal }, "an owner invitation was refused at accept");
    return true;
  }

  /** Call it in the same transaction once the invitation is marked accepted: it closes a recovery and tells the shop. */
  async accepted(client: PoolClient, invitation: InvitationRow, userId: string): Promise<void> {
    if ((await kindOf(client, invitation)) !== "lost_owner") return;
    await acceptOwnerRecovery(client, invitation.tenantId, invitation.id, userId);
  }

  /**
   * After a refusal, once its transaction rolled back: records the end of a recovery that may not go on,
   * so that the same link cannot work later. `inTx` opens the platform transaction. It never throws.
   */
  async refused(inTx: (work: (client: PoolClient) => Promise<void>) => Promise<void>, invitation: InvitationRow): Promise<void> {
    await inTx((client) => this.endIfOver(client, invitation)).catch((err: unknown) => {
      const code = (err as { code?: string } | null)?.code ?? "unknown";
      this.logger.error({ invitationId: invitation.id, code }, "the end of an owner recovery was not recorded");
    });
  }

  private async endIfOver(client: PoolClient, invitation: InvitationRow): Promise<void> {
    if ((await kindOf(client, invitation)) !== "lost_owner" || !(await ownerRecoveryTable(client)).endable) return;
    const status = await tenantStatus(client, invitation.tenantId, "no key update");
    const recovery = await lockOwnerRecovery(client, invitation.tenantId, { invitationId: invitation.id });
    if (recovery === null || isClosed(recovery)) return;
    const reason = await this.endReason(client, recovery, status);
    if (reason !== null) await endOwnerRecovery(client, recovery, reason, { userId: null, label: null, requestId: null });
  }

  private endReason(client: PoolClient, recovery: OwnerRecoveryRecord, status: string | null): ReturnType<typeof endReasonNow> {
    return endReasonNow(client, recovery, status, (users, since) => this.sessions.anyUsedSince(users, since));
  }

  private async recoveryStands(client: PoolClient, invitation: InvitationRow): Promise<string | null> {
    // Sent with the permissions, and one taken away since to pause: refuse rather than skip the checks.
    if (!(await ownerRecoveryTable(client)).usable || !(await firstOwnerTable(client)).usable) return "owner_recovery_unavailable";
    const status = await tenantStatus(client, invitation.tenantId, "no key update");
    const recovery = await lockOwnerRecovery(client, invitation.tenantId, { invitationId: invitation.id });
    if (recovery === null || isClosed(recovery)) return "owner_recovery_closed";
    const over = await this.endReason(client, recovery, status);
    return over ?? ((await wasMember(client, invitation.tenantId, invitation.email)) ? "address_was_member" : null);
  }
}

async function kindOf(client: PoolClient, invitation: InvitationRow): Promise<OwnerInvitationKind | null> {
  return (await firstOwnerTable(client)).readable ? ownerInvitationKind(client, invitation.id) : null;
}

async function firstOwnerStands(client: PoolClient, invitation: InvitationRow): Promise<string | null> {
  const status = await tenantStatus(client, invitation.tenantId, "update");
  return status === null ? "tenant_not_active" : firstOwnerRefusal(client, invitation.tenantId, status);
}
