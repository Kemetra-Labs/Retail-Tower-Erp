/**
 * Owner recoveries (RTV-58, migration 0175): the SQL, the notices and the audit rows.
 *
 * Plain functions over one `PoolClient`. The caller authorises the actor and opens the right context:
 * platform for staff and for the acceptance, the tenant's own for the shop, which may only cancel.
 * Lock order: tenant, recovery, notices. The table's guard sets every time and refuses a transition
 * out of order, a completion before the wait is over included.
 */
import { invitations, memberships } from "@data-pulse-2/db/schema";
import { and, eq, gt, inArray, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";

import type { SupportRecoveryDocument, SupportRecoveryEndReason } from "@data-pulse-2/db";
import { newId } from "@data-pulse-2/shared";

import { supportAlertRecipients, supportRequestRecipients, type SupportNoticeRecipient } from "../context";
import { bestEffort, type Failure } from "./best-effort";
import { insertNotices, supportNoticesTableUsable } from "./support-notice.store";
import { insertSupportAuditRow } from "./support-session.store";

/**
 * The wait after everyone was told, in hours. Product decision of 2026-12-24, open to change before
 * enforcement. The table refuses less than 24.
 */
const OWNER_RECOVERY_WAIT_HOURS = { someoneCanObject: 24, nobodyCanObject: 72 } as const;

type OwnerRecoveryStatus = "waiting" | "ready" | "completed" | "accepted" | "ended";

export interface OwnerRecoveryProof {
  readonly number_on_file: boolean;
  readonly called_back: boolean;
  readonly documents: readonly SupportRecoveryDocument[];
}

export interface OwnerRecoveryRecord {
  readonly id: string;
  readonly tenant_id: string;
  readonly lost_owner_user_id: string;
  readonly new_owner_email: string | null;
  readonly reason: string;
  readonly ticket_ref: string | null;
  readonly proof: OwnerRecoveryProof;
  readonly told_owner_ids: readonly string[];
  readonly wait_hours: number;
  readonly started_by_user_id: string;
  readonly started_at: Date;
  readonly ready_at: Date | null;
  readonly completed_at: Date | null;
  readonly invitation_id: string | null;
  readonly accepted_at: Date | null;
  readonly ended_at: Date | null;
  readonly end_reason: SupportRecoveryEndReason | null;
  /** Neither accepted nor ended, and out of time; nothing has recorded that yet. */
  readonly lapsed: boolean;
  readonly status: OwnerRecoveryStatus;
}

const SELECT_RECOVERY = `
  SELECT r.id, r.tenant_id, r.lost_owner_user_id, r.new_owner_email::text AS new_owner_email, r.reason, r.ticket_ref,
         json_build_object('number_on_file', r.proof_number_on_file, 'called_back', r.proof_called_back,
                           'documents', r.proof_documents) AS proof,
         r.told_owner_ids, r.wait_hours, r.started_by_user_id, r.started_at, t.ready_at, r.completed_at,
         r.invitation_id, r.accepted_at, r.ended_at, r.end_reason,
         r.completed_at IS NULL AND r.ended_at IS NULL
           AND clock_timestamp() > CASE WHEN t.told_at <= r.started_at + interval '14 days' THEN t.ready_at + interval '7 days'
                                        ELSE r.started_at + interval '14 days' END AS lapsed,
         CASE WHEN r.ended_at IS NOT NULL THEN 'ended'
              WHEN r.accepted_at IS NOT NULL THEN 'accepted'
              WHEN r.completed_at IS NOT NULL THEN 'completed'
              WHEN clock_timestamp() >= t.ready_at THEN 'ready'
              ELSE 'waiting' END AS status
    FROM support_owner_recoveries r
    CROSS JOIN LATERAL (
      SELECT told_at, told_at + make_interval(hours => r.wait_hours) AS ready_at
        FROM support_owner_recovery_told_at(r.id) AS told_at
    ) t`;

export interface OwnerRecoveryTable {
  readonly present: boolean;
  readonly readable: boolean;
  /** Enough to list and to end one: an ending must work while starting is paused. */
  readonly endable: boolean;
  /** Enough to start, complete and accept one, which also write notices. */
  readonly usable: boolean;
}

/** What this role can do. One privilege per call: a comma-separated list is true when ANY of them is held. */
export async function ownerRecoveryTable(client: PoolClient): Promise<OwnerRecoveryTable> {
  const { rows } = await client.query<Omit<OwnerRecoveryTable, "usable"> & { insertable: boolean }>(
    `SELECT t.oid IS NOT NULL AS present,
            COALESCE(has_table_privilege(t.oid, 'SELECT'), false) AS readable,
            COALESCE(has_table_privilege(t.oid, 'SELECT') AND has_table_privilege(t.oid, 'UPDATE')
                     AND has_table_privilege(n.oid, 'SELECT'), false) AS endable,
            COALESCE(has_table_privilege(t.oid, 'INSERT'), false) AS insertable
       FROM (SELECT to_regclass('public.support_owner_recoveries')::oid AS oid) t,
            (SELECT to_regclass('public.support_access_notices')::oid AS oid) n`,
  );
  const { present, readable, endable, insertable } = rows[0]!;
  return { present, readable, endable, usable: endable && insertable && (await supportNoticesTableUsable(client)) };
}

async function select(client: PoolClient, tail: string, params: readonly unknown[]): Promise<OwnerRecoveryRecord[]> {
  const { rows } = await client.query<OwnerRecoveryRecord>(`${SELECT_RECOVERY} ${tail}`, [...params]);
  const sent = rows.flatMap((row) => (row.status === "completed" && row.invitation_id !== null ? [row.invitation_id] : []));
  if (sent.length === 0) return rows;
  const expired = await drizzle(client)
    .select({ id: invitations.id })
    .from(invitations)
    .where(and(inArray(invitations.id, sent), lte(invitations.expiresAt, sql`clock_timestamp()`)));
  const gone = new Set(expired.map((row) => row.id));
  return rows.map((row) => (row.invitation_id !== null && gone.has(row.invitation_id) ? { ...row, lapsed: true } : row));
}

/** The tenant's newest 20. */
export function listOwnerRecoveries(client: PoolClient, tenantId: string): Promise<OwnerRecoveryRecord[]> {
  return select(client, "WHERE r.tenant_id = $1 ORDER BY r.started_at DESC, r.id DESC LIMIT 20", [tenantId]);
}

/** One of this tenant's, or its open one, locked until the transaction ends. */
export async function lockOwnerRecovery(
  client: PoolClient,
  tenantId: string,
  which: { readonly id: string } | { readonly invitationId: string } | "open",
): Promise<OwnerRecoveryRecord | null> {
  const [condition, value] =
    which === "open"
      ? ["r.ended_at IS NULL AND r.accepted_at IS NULL AND $2::uuid IS NULL", null]
      : "id" in which
        ? ["r.id = $2", which.id]
        : ["r.invitation_id = $2", which.invitationId];
  const rows = await select(client, `WHERE r.tenant_id = $1 AND ${condition} FOR UPDATE OF r`, [tenantId, value]);
  return rows[0] ?? null;
}

async function read(client: PoolClient, id: string): Promise<OwnerRecoveryRecord> {
  return (await select(client, "WHERE r.id = $1", [id]))[0]!;
}

export interface StartOwnerRecovery {
  readonly tenantId: string;
  readonly staffUserId: string;
  readonly lostOwnerUserId: string;
  readonly newOwnerEmail: string;
  readonly reason: string;
  readonly ticketRef: string | null;
  readonly proof: OwnerRecoveryProof;
  /** Every active owner of the shop, the lost one included. */
  readonly ownerIds: readonly string[];
  /** Every active owner and tenant admin: the people to tell. */
  readonly recipients: readonly SupportNoticeRecipient[];
}

/** The recovery, its notices and its audit row. */
export async function startOwnerRecovery(
  client: PoolClient,
  input: StartOwnerRecovery,
  requestId: string | null,
): Promise<OwnerRecoveryRecord> {
  const id = newId();
  const othersCanObject = input.recipients.some((person) => person.userId !== input.lostOwnerUserId);
  await client.query(
    `INSERT INTO support_owner_recoveries
       (id, tenant_id, lost_owner_user_id, new_owner_email, reason, ticket_ref, proof_number_on_file, proof_called_back,
        proof_documents, told_owner_ids, wait_hours, started_by_user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      id,
      input.tenantId,
      input.lostOwnerUserId,
      input.newOwnerEmail,
      input.reason,
      input.ticketRef,
      input.proof.number_on_file,
      input.proof.called_back,
      input.proof.documents,
      input.ownerIds,
      othersCanObject ? OWNER_RECOVERY_WAIT_HOURS.someoneCanObject : OWNER_RECOVERY_WAIT_HOURS.nobodyCanObject,
      input.staffUserId,
    ],
  );
  await insertNotices(
    client,
    { subject: "recovery_started", tenantId: input.tenantId, grantId: null, recoveryId: id },
    input.recipients,
  );
  const started = await read(client, id);
  await audit(client, "started", started, staffActor(input.staffUserId, requestId), {
    wait_hours: started.wait_hours,
    called_back: started.proof.called_back,
    documents: started.proof.documents,
  });
  return started;
}

/** The invitation was sent, for the first time or again. Everyone told at the start is told once. */
export async function completeOwnerRecovery(
  client: PoolClient,
  recovery: OwnerRecoveryRecord,
  by: { readonly staffUserId: string; readonly invitationId: string; readonly requestId: string | null },
): Promise<OwnerRecoveryRecord> {
  const resent = recovery.completed_at !== null;
  if (resent) {
    await client.query(`UPDATE support_owner_recoveries SET invitation_id = $2 WHERE id = $1`, [recovery.id, by.invitationId]);
  } else {
    await client.query(
      `UPDATE support_owner_recoveries SET invitation_id = $2, completed_by_user_id = $3, completed_at = now() WHERE id = $1`,
      [recovery.id, by.invitationId, by.staffUserId],
    );
    await tellAgain(client, "recovery_completed", recovery);
  }
  await audit(client, "completed", recovery, staffActor(by.staffUserId, by.requestId), { invitation_id: by.invitationId, resent });
  return read(client, recovery.id);
}

/** The new owner joined. Call it after the invitation was marked accepted. */
export async function acceptOwnerRecovery(client: PoolClient, tenantId: string, invitationId: string, newOwnerUserId: string): Promise<void> {
  const recovery = await lockOwnerRecovery(client, tenantId, { invitationId });
  if (recovery === null) throw new Error("owner recovery: the accepted invitation has none");
  await client.query(`UPDATE support_owner_recoveries SET accepted_at = now(), new_owner_email = NULL WHERE id = $1`, [recovery.id]);
  await tellAgain(client, "recovery_accepted", recovery);
  await audit(client, "accepted", recovery, { userId: newOwnerUserId, label: null, requestId: null }, { invitation_id: invitationId });
}

export interface OwnerRecoveryActor {
  /** Null when no person ended it. */
  readonly userId: string | null;
  /** Null for the shop's own people. */
  readonly label: null | undefined;
  readonly requestId: string | null;
}
export function staffActor(userId: string, requestId: string | null): OwnerRecoveryActor {
  return { userId, label: undefined, requestId };
}

/** End an open one and revoke its unused invitation, which `FirstOwnerAcceptGate` refuses as well. */
export async function endOwnerRecovery(
  client: PoolClient,
  recovery: OwnerRecoveryRecord,
  reason: SupportRecoveryEndReason,
  actor: OwnerRecoveryActor,
): Promise<OwnerRecoveryRecord> {
  const isCancel = reason === "cancelled_by_shop" || reason === "cancelled_by_staff";
  await client.query(
    `UPDATE support_owner_recoveries
        SET ended_at = now(), end_reason = $2, ended_by_user_id = $3, new_owner_email = NULL WHERE id = $1`,
    [recovery.id, reason, isCancel ? actor.userId : null],
  );
  if (recovery.invitation_id !== null) {
    await drizzle(client)
      .update(invitations)
      .set({ status: "revoked", updatedAt: sql`now()` })
      .where(and(eq(invitations.id, recovery.invitation_id), eq(invitations.status, "pending")));
  }
  await audit(client, "ended", recovery, actor, { end_reason: reason });
  return read(client, recovery.id);
}

/** Whether one of these people used the Console since then: `SessionRepository.anyUsedSince`. */
export type OwnerVisits = (userIds: readonly string[], since: Date) => Promise<boolean>;

/** Why an open recovery may not go on, or null. */
export async function endReasonNow(
  client: PoolClient,
  recovery: OwnerRecoveryRecord,
  tenantStatus: string | null,
  visits: OwnerVisits,
): Promise<SupportRecoveryEndReason | null> {
  if (tenantStatus !== "active") return "tenant_suspended";
  if (recovery.lapsed) return "lapsed";
  const owners = new Set((await supportRequestRecipients(client, recovery.tenant_id)).map((person) => person.userId));
  const alerted = new Set((await supportAlertRecipients(client, recovery.tenant_id)).map((person) => person.userId));
  const told = await toldPeople(client, recovery.id);
  // Someone who is an owner now and was not one at the start was not told, and can speak for the shop.
  if (owners.size !== recovery.told_owner_ids.length) return "members_changed";
  if (!recovery.told_owner_ids.every((id) => owners.has(id)) || !told.every((id) => alerted.has(id))) return "members_changed";
  // A role taken away and given back in between kept that person from cancelling.
  const changed = await drizzle(client)
    .select({ id: memberships.id })
    .from(memberships)
    .where(and(eq(memberships.tenantId, recovery.tenant_id), inArray(memberships.userId, told), gt(memberships.updatedAt, recovery.started_at)))
    .limit(1);
  if (changed.length > 0) return "members_changed";
  return (await visits(recovery.told_owner_ids, recovery.started_at)) ? "owner_signed_in" : null;
}

/**
 * End the open recovery of a tenant that stops being, or is about to become, active; in the caller's
 * platform transaction, after it locked the tenant row. Returns why it could not look, or null.
 */
export async function endOwnerRecoveryOfTenant(
  client: PoolClient,
  tenantId: string,
  by: { readonly actorUserId: string; readonly requestId: string | null },
): Promise<Failure | null> {
  const table = await ownerRecoveryTable(client);
  if (!table.endable) return table.present ? "not_permitted" : null;
  const open = await lockOwnerRecovery(client, tenantId, "open");
  if (open !== null) await endOwnerRecovery(client, open, "tenant_suspended", staffActor(by.actorUserId, by.requestId));
  return null;
}

/** `endOwnerRecoveryOfTenant` that never fails the caller. */
export function tryEndOwnerRecoveryOfTenant(
  client: PoolClient,
  tenantId: string,
  by: { readonly actorUserId: string; readonly requestId: string | null },
): Promise<Failure | null> {
  return bestEffort(client, () => endOwnerRecoveryOfTenant(client, tenantId, by));
}

/** For 7 days after a new owner joined, the staff who started that, completed it or sent the link used get no approval in the shop. */
export async function isCoolingOff(client: PoolClient, tenantId: string, staffUserId: string): Promise<boolean> {
  if (!(await ownerRecoveryTable(client)).readable) return false;
  const { rows } = await client.query<{ invitation_id: string; took_part: boolean }>(
    `SELECT invitation_id, $2::uuid IN (started_by_user_id, completed_by_user_id) AS took_part
       FROM support_owner_recoveries
      WHERE tenant_id = $1 AND accepted_at > clock_timestamp() - interval '7 days'`,
    [tenantId, staffUserId],
  );
  if (rows.length === 0 || rows.some((row) => row.took_part)) return rows.length > 0;
  const sent = await drizzle(client)
    .select({ id: invitations.id })
    .from(invitations)
    .where(and(inArray(invitations.id, rows.map((row) => row.invitation_id)), eq(invitations.invitedByUserId, staffUserId)))
    .limit(1);
  return sent.length > 0;
}

async function toldPeople(client: PoolClient, recoveryId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT recipient_user_id AS id FROM support_access_notices WHERE recovery_id = $1 AND subject_type = 'recovery_started'`,
    [recoveryId],
  );
  return rows.map((row) => row.id);
}

async function tellAgain(
  client: PoolClient,
  subject: "recovery_completed" | "recovery_accepted",
  recovery: OwnerRecoveryRecord,
): Promise<void> {
  await insertNotices(
    client,
    { subject, tenantId: recovery.tenant_id, grantId: null, recoveryId: recovery.id },
    (await toldPeople(client, recovery.id)).map((userId) => ({ userId, kind: "member" })),
  );
}

/** `platform.owner_recovery.*`, `OwnerRecoveryAuditMetadata`: never the address or the reason. */
function audit(
  client: PoolClient,
  change: "started" | "completed" | "accepted" | "ended",
  recovery: OwnerRecoveryRecord,
  actor: OwnerRecoveryActor,
  extra: Readonly<Record<string, unknown>>,
): Promise<void> {
  return insertSupportAuditRow(client, {
    tenantId: recovery.tenant_id,
    actorUserId: actor.userId,
    ...(actor.label === null ? { actorLabel: null } : {}),
    action: `platform.owner_recovery.${change}`,
    target: { type: "owner_recovery", id: recovery.id },
    requestId: actor.requestId,
    metadata: { recovery_id: recovery.id, ...extra },
  });
}
