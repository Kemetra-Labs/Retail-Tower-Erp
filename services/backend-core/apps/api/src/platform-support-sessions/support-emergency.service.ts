/**
 * SupportEmergencyService (RTV-58): entering a shop when selling has stopped and no owner can be
 * reached, what staff report afterwards, the owner's review, and each person's own notices.
 *
 * Nobody enters unseen: the entry, a notice to every person who can be told and the audit row are one
 * transaction, and there is no entry while the worker is not sending notices. The server cannot check
 * that selling stopped, but an owner who stopped an entry can be reached, so for a day staff must ask; the shop reads the reason and the contact attempts and closes the review.
 */
import { ServiceUnavailableException, type ConflictException } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";

import type { Principal } from "../auth";
import { supportAlertRecipients, type MembershipRepository, type ResolvedContext } from "../context";
import { isOver, shopBody, staffBody, type ShopGrantBody, type StaffGrantBody } from "./support-access.bodies";
import {
  alreadyOpen,
  conflict,
  forbidden,
  isPgError,
  notFound,
  SupportAccessCallers,
  unavailable,
  type ShopCaller,
} from "./support-access.callers";
import type { StartEmergencyInput } from "./support-access.dto";
import {
  closeEmergencyReview,
  insertEmergency,
  lockGrant,
  ownerAnsweredEmergencyLately,
  recordEmergencyStarted,
  recordReported,
  recordReviewClosed,
  reportEmergency,
} from "./support-access.store";
import type { SupportNoticeLiveness } from "./support-notice.liveness";
import {
  insertNotices,
  listUnseenNotices,
  markNoticeSeen,
  supportNoticesTableUsable,
  type NoticeRecord,
} from "./support-notice.store";

export interface NoticeBody {
  readonly id: string;
  readonly subject: NoticeRecord["subject_type"];
  readonly grant_id: string | null;
  readonly created_at: string;
  readonly seen_at: string | null;
}

export class SupportEmergencyService extends SupportAccessCallers {
  constructor(
    pool: Pool,
    memberships: MembershipRepository,
    private readonly notices: SupportNoticeLiveness,
  ) {
    super(pool, memberships);
  }

  async start(principal: Principal | undefined, input: StartEmergencyInput, requestId: string | null): Promise<StaffGrantBody> {
    const staffUserId = await this.requireStaff(principal);
    // Before the transaction: Redis must not hold a database connection.
    if (!(await this.notices.isAlive())) {
      throw new ServiceUnavailableException({
        code: "support_notices_unavailable",
        message: "Notices are not being sent at the moment, so nobody may enter",
      });
    }
    const tenantId = input.tenant_id;
    try {
      return await this.asStaff(async (client) => {
        await requireNotices(client);
        await this.requireEnterable(client, tenantId, staffUserId);
        if (await ownerAnsweredEmergencyLately(client, tenantId)) {
          throw conflict("support_owner_reachable", "The shop's owner stopped or reviewed an emergency entry in the last 24 hours; ask for access instead");
        }
        const recipients = await supportAlertRecipients(client, tenantId);
        if (recipients.length === 0) throw conflict("support_nobody_to_notify", "Nobody in this shop can be told");
        const grant = await insertEmergency(client, {
          tenantId,
          staffUserId,
          reason: input.reason,
          ticketRef: input.ticket_ref ?? null,
          contactAttempts: input.contact_attempts,
        });
        await insertNotices(client, { subject: "emergency", tenantId, grantId: grant.id }, recipients);
        await recordEmergencyStarted(client, grant, { kind: "platform_admin", userId: staffUserId, requestId });
        return staffBody(client, grant);
      });
    } catch (err) {
      throw alreadyOpen(err) ?? err;
    }
  }

  async report(principal: Principal | undefined, id: string, report: string, requestId: string | null): Promise<StaffGrantBody> {
    const staffUserId = await this.requireStaff(principal);
    return this.asStaff(async (client) => {
      const grant = await lockGrant(client, id, { staffUserId });
      if (grant === null) throw notFound();
      if (grant.kind !== "emergency" || !isOver(grant) || grant.reported_at !== null) throw notReportable();
      const reported = await reportEmergency(client, id, report);
      await recordReported(client, reported, { kind: "platform_admin", userId: staffUserId, requestId });
      return staffBody(client, reported);
    });
  }

  closeReview(context: ResolvedContext | undefined, id: string, requestId: string | null): Promise<ShopGrantBody> {
    return this.asShop(context, ["owner"], async (client, caller) => {
      const grant = await lockGrant(client, id, caller);
      if (grant?.staff_user_id === caller.userId) throw forbidden("You cannot review your own entry");
      if (grant === null) throw notFound();
      if (grant.kind !== "emergency" || !isOver(grant) || grant.reviewed_at !== null) throw notReviewable();
      const closed = await closeEmergencyReview(client, id, caller.userId).catch((err: unknown) => {
        // The caller lost the owner role between our check and the write.
        throw isPgError(err, "42501") ? forbidden("This needs the shop's owner") : err;
      });
      await recordReviewClosed(client, closed, { kind: "shop_owner", userId: caller.userId, requestId });
      return shopBody(client, closed);
    });
  }

  listNotices(context: ResolvedContext | undefined): Promise<{ readonly items: readonly NoticeBody[] }> {
    return this.asNoticeReader(context, async (client, { tenantId, userId }) => ({
      items: (await listUnseenNotices(client, tenantId, userId)).map(noticeBody),
    }));
  }

  markSeen(context: ResolvedContext | undefined, id: string): Promise<NoticeBody> {
    return this.asNoticeReader(context, async (client, { tenantId, userId }) => {
      const notice = await markNoticeSeen(client, tenantId, userId, id);
      if (notice === null) throw notFound();
      return noticeBody(notice);
    });
  }

  private asNoticeReader<T>(
    context: ResolvedContext | undefined,
    work: (client: PoolClient, caller: ShopCaller) => Promise<T>,
  ): Promise<T> {
    return this.asShop(context, ["owner", "tenant_admin"], async (client, caller) => {
      await requireNotices(client);
      return work(client, caller);
    });
  }
}

async function requireNotices(client: PoolClient): Promise<void> {
  if (!(await supportNoticesTableUsable(client))) throw unavailable();
}

function noticeBody(notice: NoticeRecord): NoticeBody {
  return {
    id: notice.id,
    subject: notice.subject_type,
    grant_id: notice.grant_id,
    created_at: notice.created_at.toISOString(),
    seen_at: notice.seen_at?.toISOString() ?? null,
  };
}

function notReportable(): ConflictException {
  return conflict("support_access_not_reportable", "Only an emergency entry that is over can be reported, once");
}

function notReviewable(): ConflictException {
  return conflict("support_access_not_reviewable", "Only an emergency entry that is over can be reviewed, once");
}
