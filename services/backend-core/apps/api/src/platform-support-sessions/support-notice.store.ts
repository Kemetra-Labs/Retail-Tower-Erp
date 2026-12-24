/**
 * Support access notices (RTV-58, migration 0172), the API's side: it inserts them, unsent, in the
 * transaction of what they tell about, and shows each person their own. The worker sends them.
 *
 * An emergency entry is not possible without its notices. A request's or a suspension's notice is best effort: it never fails or holds up the change itself,
 * and it is written only while `SUPPORT_NOTICES_ENABLED` is on, so nothing old goes out when it is
 * turned on.
 */
import type { PoolClient } from "pg";

import type { SupportNoticeSubject } from "@data-pulse-2/db";
import { newId, supportNoticesEnabled } from "@data-pulse-2/shared";

import { liveUserIds } from "../auth";
import { supportAlertRecipients, supportRequestRecipients, type SupportNoticeRecipient } from "../context";
import { bestEffort, type Failure } from "./best-effort";

/** Whether 0172 is applied and this role may read and write the notices. */
export async function supportNoticesTableUsable(client: PoolClient): Promise<boolean> {
  // One privilege per call: a comma-separated list is true when ANY of them is held.
  const { rows } = await client.query<{ ok: boolean | null }>(
    `SELECT has_table_privilege(t.oid, 'SELECT') AND has_table_privilege(t.oid, 'INSERT')
        AND has_table_privilege(t.oid, 'UPDATE') AS ok
       FROM (SELECT to_regclass('public.support_access_notices')::oid AS oid) t`,
  );
  return rows[0]?.ok === true;
}

export async function insertNotices(
  client: PoolClient,
  about: { readonly subject: SupportNoticeSubject; readonly tenantId: string; readonly grantId: string | null; readonly recoveryId?: string },
  recipients: readonly SupportNoticeRecipient[],
): Promise<void> {
  if (recipients.length === 0) return;
  // Named only when needed, so the other notices still work on a database without 0175.
  const column = about.recoveryId === undefined ? "" : "recovery_id, ";
  await client.query(
    `INSERT INTO support_access_notices
       (id, tenant_id, subject_type, subject_id, grant_id, ${column}recipient_user_id, recipient_kind)
     SELECT r.id, $1, $2, $3, $4, ${column === "" ? "" : "$3, "}r.user_id, r.kind
       FROM unnest($5::uuid[], $6::uuid[], $7::text[]) AS r(id, user_id, kind)`,
    [
      about.tenantId,
      about.subject,
      about.grantId ?? about.recoveryId ?? newId(),
      about.grantId,
      recipients.map(() => newId()),
      recipients.map((r) => r.userId),
      recipients.map((r) => r.kind),
    ],
  );
}

/** Tell the shop's owners that staff ask for access. No owner: no notice. */
export function tryNotifyRequest(client: PoolClient, tenantId: string, grantId: string): Promise<Failure | null> {
  return tryNotify(client, async () => {
    await insertNotices(client, { subject: "request", tenantId, grantId }, await supportRequestRecipients(client, tenantId));
  });
}

/** Tell the shop that its account was suspended. */
export function tryNotifySuspension(client: PoolClient, tenantId: string): Promise<Failure | null> {
  return tryNotify(client, async () => {
    await insertNotices(client, { subject: "suspension", tenantId, grantId: null }, await supportAlertRecipients(client, tenantId));
  });
}

/** The entries with an email the mail service has not accepted 15 minutes on. A deleted account does not count. */
export async function grantsWithOverdueNotice(client: PoolClient, grantIds: readonly string[]): Promise<ReadonlySet<string>> {
  if (grantIds.length === 0) return new Set();
  // Nothing shows that the notices went out.
  if (!(await supportNoticesTableUsable(client))) return new Set(grantIds);
  const { rows } = await client.query<{ grant_id: string; recipient_user_id: string }>(
    `SELECT grant_id, recipient_user_id FROM support_access_notices
      WHERE grant_id = ANY($1::uuid[]) AND state = 'pending' AND created_at < clock_timestamp() - interval '15 minutes'`,
    [grantIds],
  );
  const live = await liveUserIds(client, rows.map((row) => row.recipient_user_id));
  return new Set(rows.filter((row) => live.has(row.recipient_user_id)).map((row) => row.grant_id));
}

export interface NoticeRecord {
  readonly id: string;
  readonly subject_type: Extract<SupportNoticeSubject, "emergency" | "suspension">;
  readonly grant_id: string | null;
  readonly created_at: Date;
  readonly seen_at: Date | null;
}
const NOTICE = "id, subject_type, grant_id, created_at, seen_at";
/** A person's own notices about a tenant, as the support page shows them; owner recoveries have their own list. $1 tenant, $2 person. */
const OWN_NOTICES = `tenant_id = $1 AND recipient_user_id = $2 AND recipient_kind = 'member' AND subject_type IN ('emergency', 'suspension')`;

/** Oldest first, at most 100. */
export async function listUnseenNotices(client: PoolClient, tenantId: string, userId: string): Promise<NoticeRecord[]> {
  const { rows } = await client.query<NoticeRecord>(
    `SELECT ${NOTICE} FROM support_access_notices WHERE ${OWN_NOTICES} AND seen_at IS NULL
      ORDER BY created_at, id LIMIT 100`,
    [tenantId, userId],
  );
  return rows;
}

/** Mark it seen; the first time is kept. Null when it is not this person's notice. */
export async function markNoticeSeen(client: PoolClient, tenantId: string, userId: string, id: string): Promise<NoticeRecord | null> {
  const locked = await client.query<NoticeRecord>(
    `SELECT ${NOTICE} FROM support_access_notices WHERE ${OWN_NOTICES} AND id = $3 FOR UPDATE`,
    [tenantId, userId, id],
  );
  const notice = locked.rows[0];
  if (notice === undefined || notice.seen_at !== null) return notice ?? null;
  const { rows } = await client.query<NoticeRecord>(
    `UPDATE support_access_notices SET seen_at = now() WHERE id = $1 RETURNING ${NOTICE}`,
    [id],
  );
  return rows[0] ?? null;
}

async function tryNotify(client: PoolClient, write: () => Promise<void>): Promise<Failure | null> {
  if (!supportNoticesEnabled()) return null;
  return bestEffort(client, async () => {
    if (!(await supportNoticesTableUsable(client))) return "notices table not usable";
    await write();
    return null;
  });
}
