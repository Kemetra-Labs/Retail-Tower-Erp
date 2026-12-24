/**
 * RTV-58 — Postgres side of the support notice sweep (migration 0172).
 *
 * Every statement on a tenant runs in its own transaction under that tenant's context, never as
 * platform admin: the table's guard lets only that context record progress. A suspended tenant is
 * swept too, because its owner is told about the suspension.
 *
 * Claim: a short transaction locks one due notice (SKIP LOCKED, so two workers never take the same
 * one), counts the attempt and commits BEFORE the send. A send that fails, or a worker that dies,
 * leaves the notice pending: it is due again after 2 minutes, doubling up to an hour. So a crash
 * between the send and `markSent` can send one mail twice; it never loses one.
 *
 * A notice nobody needs any more is `skipped` instead: its request was answered or lapsed, the
 * person who would answer it is no longer an owner, or the recipient's account was deleted.
 *
 * Other modules' data comes through their worker ports, on this transaction's client.
 */
import type { Pool, PoolClient } from "pg";

import { runWithTenantContext, type SupportNoticeRecipientKind, type SupportNoticeSubject } from "@data-pulse-2/db";

import { liveUserEmails, userShownName } from "../auth";
import { isActiveOwner } from "../memberships";
import { listAllTenantIds, tenantName } from "../tenants";

/** A claimed notice, ready to be rendered and sent. */
export interface DueNotice {
  readonly id: string;
  readonly subject: SupportNoticeSubject;
  readonly to: string;
  readonly shopName: string;
  readonly staffName: string | null;
  readonly repair: boolean;
  readonly canAct: boolean;
}

export type ClaimedNotice = { readonly kind: "due"; readonly notice: DueNotice } | { readonly kind: "skipped" };

/** One tenant's notices of the last day: what tells a mail outage from one wrong address. */
export interface SupportNoticeTimes {
  /** When its newest notice that was tried and never sent was created; one skipped since counts too. */
  readonly failingSince: Date | null;
  readonly lastSent: Date | null;
}

export interface SupportNoticeRepository {
  /** Whether 0172 is applied and this role holds the hand-run grants. */
  isUsable(): Promise<boolean>;
  /** Every tenant id, whatever its status. */
  listTenantIds(): Promise<string[]>;
  /** Claim the tenant's oldest due notice, or skip it; null when none is due. */
  claimNext(tenantId: string): Promise<ClaimedNotice | null>;
  markSent(tenantId: string, noticeId: string): Promise<void>;
  recentTimes(tenantId: string): Promise<SupportNoticeTimes>;
}

interface LockedNotice {
  readonly id: string;
  readonly subject_type: SupportNoticeSubject;
  readonly recipient_user_id: string;
  readonly recipient_kind: SupportNoticeRecipientKind;
  readonly staff_user_id: string | null;
  readonly grant_kind: string | null;
  readonly awaits_answer: boolean;
}

/** A subject a newer version added stays pending for a worker that has the words for it. */
const KNOWN_SUBJECTS: readonly SupportNoticeSubject[] = ["request", "emergency", "suspension"];

const LOCK_NEXT_DUE = `
  SELECT n.id, n.subject_type, n.recipient_user_id, n.recipient_kind, g.staff_user_id, g.kind AS grant_kind,
         COALESCE(g.decided_at IS NULL AND g.ended_at IS NULL AND g.request_expires_at > clock_timestamp(), false) AS awaits_answer
    FROM support_access_notices n
    LEFT JOIN support_access_grants g ON g.id = n.grant_id
   WHERE n.tenant_id = $1 AND n.state = 'pending' AND n.subject_type = ANY ($2::text[])
     AND (n.last_attempt_at IS NULL
          OR n.last_attempt_at <= clock_timestamp()
             - LEAST(interval '1 hour', interval '2 minutes' * power(2, LEAST(n.attempts - 1, 5))))
   ORDER BY n.created_at, n.id
   LIMIT 1
   FOR UPDATE OF n SKIP LOCKED`;

const RECENT_TIMES = `
  SELECT (SELECT max(created_at) FROM support_access_notices
           WHERE tenant_id = $1 AND state <> 'sent' AND attempts > 0
             AND created_at > clock_timestamp() - interval '1 day') AS failing_since,
         (SELECT max(sent_at) FROM support_access_notices
           WHERE tenant_id = $1 AND state = 'sent' AND sent_at > clock_timestamp() - interval '1 day') AS last_sent`;

export class PgSupportNoticeRepository implements SupportNoticeRepository {
  constructor(private readonly pool: Pool) {}

  async isUsable(): Promise<boolean> {
    // One privilege per call: a comma-separated list is true when ANY of them is held.
    const { rows } = await this.pool.query<{ ok: boolean | null }>(
      `SELECT has_table_privilege(to_regclass('public.support_access_notices'), 'SELECT')
          AND has_table_privilege(to_regclass('public.support_access_notices'), 'UPDATE')
          AND has_table_privilege(to_regclass('public.support_access_grants'), 'SELECT') AS ok`,
    );
    return rows[0]?.ok === true;
  }

  listTenantIds(): Promise<string[]> {
    return listAllTenantIds(this.pool);
  }

  claimNext(tenantId: string): Promise<ClaimedNotice | null> {
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
      const { rows } = await client.query<LockedNotice>(LOCK_NEXT_DUE, [tenantId, KNOWN_SUBJECTS]);
      const locked = rows[0];
      if (locked === undefined) return null;
      const to = await recipientAddress(client, tenantId, locked);
      if (to === null) {
        await client.query(`UPDATE support_access_notices SET state = 'skipped' WHERE id = $1`, [locked.id]);
        return { kind: "skipped" };
      }
      await client.query(
        `UPDATE support_access_notices SET attempts = attempts + 1, last_attempt_at = clock_timestamp() WHERE id = $1`,
        [locked.id],
      );
      return {
        kind: "due",
        notice: {
          id: locked.id,
          subject: locked.subject_type,
          to,
          shopName: await tenantName(client, tenantId),
          staffName: locked.staff_user_id === null ? null : await userShownName(client, locked.staff_user_id),
          repair: locked.grant_kind === "repair",
          canAct: locked.recipient_kind === "member",
        },
      };
    });
  }

  markSent(tenantId: string, noticeId: string): Promise<void> {
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
      await client.query(
        `UPDATE support_access_notices SET state = 'sent', sent_at = clock_timestamp() WHERE id = $1 AND state = 'pending'`,
        [noticeId],
      );
    });
  }

  recentTimes(tenantId: string): Promise<SupportNoticeTimes> {
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
      const { rows } = await client.query<{ failing_since: Date | null; last_sent: Date | null }>(RECENT_TIMES, [tenantId]);
      return { failingSince: rows[0]?.failing_since ?? null, lastSent: rows[0]?.last_sent ?? null };
    });
  }
}

/** Where to send it, or null when nobody needs it any more. An emergency and a suspension are always told. */
async function recipientAddress(client: PoolClient, tenantId: string, notice: LockedNotice): Promise<string | null> {
  if (notice.subject_type === "request") {
    if (!notice.awaits_answer) return null;
    if (!(await isActiveOwner(client, tenantId, notice.recipient_user_id))) return null;
  }
  return (await liveUserEmails(client, [notice.recipient_user_id]))[0]?.email ?? null;
}

/** No-DB path (dev / CI without DATABASE_URL): never usable. */
export class NoOpSupportNoticeRepository implements SupportNoticeRepository {
  isUsable(): Promise<boolean> {
    return Promise.resolve(false);
  }
  listTenantIds(): Promise<string[]> {
    return Promise.resolve([]);
  }
  claimNext(): Promise<null> {
    return Promise.resolve(null);
  }
  markSent(): Promise<void> {
    return Promise.resolve();
  }
  recentTimes(): Promise<SupportNoticeTimes> {
    return Promise.resolve({ failingSince: null, lastSent: null });
  }
}
